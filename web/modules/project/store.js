/** 工程状态 + 音频 Blob（IndexedDB） */

import { uid } from '../foundation/id.js';
import { normalizeEffectInstance } from "../plugins/catalog.js";
import { normalizeMidiSync } from "../midi/clock.js";
import { normalizeAudioInputSettings } from "../audio/input.js";
import { normalizeMidiRegions } from "../midi/regions.js";
import { audioStorageKey, idbGet, idbPut, idbDel, idbPutBatch, idbDeleteBatch } from "./storage.js";
import { validateProjectBundle, prepareBundleMedia, readAudioDuration } from "./bundle.js";
import { requiredAudioDuration } from "./media.js";
import { importAudioBlobs, importAudioUrls } from "./asset-import.js";
import { pickGenerationMetadata } from "./generation-metadata.js";
import { validateChordTrack } from "../midi/chord-track.js";
import { validateSongSections } from "../foundation/song-sections.js";

const META_KEY = "music-cursor-project-v2";
const VERSION_META_KEY = "chatdaw-project-versions-v1";
const RECOVERY_META_KEY = "chatdaw-unreadable-project-v1";
const PROJECT_SCHEMA_VERSION = 17;

const MIDI_WAVEFORMS = new Set(["sine", "triangle", "square", "sawtooth"]);

function normalizeMidiInstrument(config, legacy = "synth") {
  const source = config && typeof config === "object" ? config : {};
  const waveform = MIDI_WAVEFORMS.has(source.waveform) ? source.waveform : "triangle";
  const type = source.type === "external-midi" || source.type === "native-au-instrument" || source.type === "builtin-piano" || source.type === "builtin-drums"
    ? source.type
    : legacy === "piano" || source.preset === "studio-grand" ? "builtin-piano" : "builtin-synth";
  const normalized = {
    type,
    name: type === "builtin-drums" ? "内置电子鼓" : type === "builtin-piano" ? "内置钢琴 · Salamander" : source.name || (type === "external-midi" ? "外部 MIDI 音源" : type === "native-au-instrument" ? "AU 音源" : legacy === "synth" ? "内置合成器" : String(legacy)),
    ...(type === "builtin-piano" ? { preset: "salamander" } : {}),
    waveform,
    outputId: type === "external-midi" ? String(source.outputId || "") : "",
    outputName: type === "external-midi" ? String(source.outputName || "") : "",
  };
  if (type !== "native-au-instrument") return normalized;
  return {
    ...normalized,
    pluginId: String(source.pluginId || source.id || ""),
    provider: String(source.provider || "native:au"),
    format: String(source.format || "AU"),
    componentType: String(source.componentType || "aumu"),
    componentSubType: String(source.componentSubType || ""),
    componentManufacturer: String(source.componentManufacturer || ""),
    guiAvailable: Boolean(source.guiAvailable),
    audioReady: source.audioReady !== false,
    params: source.params && typeof source.params === "object" ? { ...source.params } : {},
  };
}

function createDefaultReturns() {
  return [{
    id: "return-reverb",
    kind: "return",
    name: "混响 Return",
    volume: 0.9,
    pan: 0,
    mute: false,
    solo: false,
    effects: [{
      id: "fx-return-reverb",
      pluginId: "builtin:reverb",
      type: "reverb",
      name: "混响",
      provider: "builtin",
      bypass: false,
      params: { seconds: 2.4, decay: 2.4, wet: 0.72, dry: 0 },
    }],
    automation: { volume: [], pan: [], plugins: {} },
  }];
}

export function createEmptyProject() {
  const mainTrack = {
    id: uid("t"),
    kind: "audio",
    name: "主轨",
    volume: 0.85,
    pan: 0,
    mute: false,
    solo: false,
    effects: [],
    automation: { volume: [], pan: [] },
    sends: { reverb: 0 },
    sidechain: { enabled: false, mode: "ducking", sourceTrackId: null, sources: [], targetEffectId: null, amount: 0.55, sourceMode: "post-fader", attack: 0.01, release: 0.18, eq: { enabled: false, lowCutHz: 20, highCutHz: 20000 } },
    clips: [],
  };
  const auxTrack = {
    id: uid("t"),
    kind: "audio",
    name: "副轨 1",
    volume: 0.85,
    pan: 0,
    mute: false,
    solo: false,
    effects: [],
    automation: { volume: [], pan: [] },
    sends: { reverb: 0 },
    sidechain: { enabled: false, mode: "ducking", sourceTrackId: null, sources: [], targetEffectId: null, amount: 0.55, sourceMode: "post-fader", attack: 0.01, release: 0.18, eq: { enabled: false, lowCutHz: 20, highCutHz: 20000 } },
    clips: [],
  };
    return {
      schemaVersion: PROJECT_SCHEMA_VERSION,
      id: globalThis.crypto?.randomUUID?.() || uid("project"),
      name: "未命名工程",
      bpm: 120,
      timeSignature: [4, 4],
      tempoMap: [{ beat: 0, bpm: 120 }],
      timeSignatureMap: [{ beat: 0, numerator: 4, denominator: 4 }],
      snap: true,
      gridDivision: 0.25,
      loop: { enabled: false, startBeat: 0, endBeat: 16 },
      timeSelection: { enabled: false, startBeat: 0, endBeat: 4, scope: "all", trackId: null },
      metronome: false,
      midiRecording: {
        punchEnabled: false,
        punchStartBeat: 0,
        punchEndBeat: 16,
        preRollBeats: 0,
        overdub: true,
      },
      midiSync: normalizeMidiSync(),
      audioInput: normalizeAudioInputSettings(),
      pxPerBeat: 56,
      trackHeight: 108,
      timelineBeats: 64,
      master: {
        volume: 0.9,
        limiterEnabled: false,
        limiterCeilingDb: -0.1,
        limiterRelease: 0.1,
      },
      returns: createDefaultReturns(),
      selectedClipId: null,
      selectedClipIds: [],
      selectedTrackId: mainTrack.id,
    tracks: [mainTrack, auxTrack],
    files: [],
  };
}


export class ProjectStore {
  constructor() {
    this.project = createEmptyProject();
    this.listeners = new Set();
    this.saveListeners = new Set();
    this.objectUrls = new Map();
    this.operationAssets = new Map();
    this.operationEpoch = 0;
    this.history = [];
    this.future = [];
    this.restoring = false;
    this.lastSavedAt = 0;
    this.saveState = "saved";
    this.saveError = "";
    this.saveTimer = 0;
    this.historyGroupDepth = 0;
    this.historyGroupDirty = false;
    this.revision = 0;
    this.persistedMetadata = undefined;
    this.persistenceBlocked = "";
    this.persistenceLease = null;
    this.loadWarnings = [];
    this.resourceDiagnostics = { ok: true, missingFiles: [], referencedMissingFiles: [] };
    this.versionHistory = this.loadVersionHistory();
    this.lastVersionAt = this.versionHistory[0]?.createdAt || 0;
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  subscribeSaveStatus(fn) {
    this.saveListeners.add(fn);
    fn({ state: this.saveState, lastSavedAt: this.lastSavedAt, error: this.saveError });
    return () => this.saveListeners.delete(fn);
  }

  emit({ history = true, persist = true } = {}) {
    this.revision += 1;
    if (history && !this.restoring) {
      if (this.historyGroupDepth > 0) {
        this.historyGroupDirty = true;
      } else {
        this.pushHistory();
        this.future = [];
      }
    }
    if (persist === "immediate") this.persistMeta();
    else if (persist) this.schedulePersist();
    for (const fn of this.listeners) fn(this.project);
  }

  getRevision() {
    return this.revision;
  }

  ensureProjectIdentity() {
    this.assertPersistenceCurrent();
    if (typeof this.project.id !== "string" || !this.project.id.trim()) this.project.id = globalThis.crypto?.randomUUID?.() || uid("project");
    if (!this.persistMeta()) throw new Error("无法保存工程标识，未提交音乐生成任务");
    return this.project.id;
  }

  async acquirePersistenceLease() {
    if (this.persistenceLease !== null) return this.persistenceLease === "held";
    this.persistenceLease = "pending";
    if (!globalThis.navigator?.locks?.request) {
      this.persistenceLease = "unavailable";
      this.saveError = "当前环境不支持安全写入锁，请使用本机 Chrome 打开；本窗口可导出工程副本";
      this.setSaveState("error");
      return false;
    }
    return new Promise(resolve => {
      // Keep one writer for this browser origin until the owning page closes.
      navigator.locks.request("chatdaw-project-writer-v1", { ifAvailable: true }, lock => {
        this.persistenceLease = lock ? "held" : "blocked";
        if (!lock) {
          this.saveError = "另一个窗口正在编辑，本窗口不写入自动保存；可导出副本，关闭其他窗口后刷新再编辑";
          this.setSaveState("error");
        }
        resolve(Boolean(lock));
        return lock ? new Promise(() => {}) : undefined;
      }).catch(() => {
        this.persistenceLease = "unavailable";
        this.saveError = "工程写入锁不可用，本窗口不写入自动保存；请导出副本后重新打开";
        this.setSaveState("error");
        resolve(false);
      });
    });
  }

  assertPersistenceCurrent({ allowRecovery = false } = {}) {
    if (this.persistenceLease !== null && this.persistenceLease !== "held") throw new Error(this.saveError || "本窗口没有工程写入权限，请导出副本后重新打开");
    if (this.persistenceBlocked && !allowRecovery) throw new Error(this.persistenceBlocked);
    if (this.persistenceBlocked && allowRecovery && this.persistedMetadata === undefined) throw new Error("无法读取原保存状态，请恢复浏览器存储访问后重新打开；未替换未知工程");
    if (this.persistedMetadata !== undefined && localStorage.getItem(META_KEY) !== this.persistedMetadata) {
      throw new Error("本地工程已被其他窗口修改，请先导出本窗口副本，再刷新核对；未覆盖已保存工程");
    }
  }

  getProjectSnapshot() {
    return structuredClone(this.project);
  }

  loadVersionHistory() {
    try {
      const parsed = JSON.parse(localStorage.getItem(VERSION_META_KEY) || "[]");
      return Array.isArray(parsed)
        ? parsed.filter((item) => item?.id && item?.project && item.createdAt).slice(0, 20)
        : [];
    } catch {
      return [];
    }
  }

  listProjectVersions() {
    return this.versionHistory.map(({ project, ...version }) => structuredClone(version));
  }

  createProjectVersion(label = "自动保存") {
    this.assertPersistenceCurrent();
    const version = makeProjectVersion(this.project, this.revision, label);
    const versions = [version, ...this.versionHistory].slice(0, 20);
    localStorage.setItem(VERSION_META_KEY, JSON.stringify(versions));
    this.versionHistory = versions;
    this.lastVersionAt = version.createdAt;
    return structuredClone(version);
  }

  restoreProjectVersion(versionId) {
    this.assertPersistenceCurrent();
    const version = this.versionHistory.find((item) => item.id === versionId);
    if (!version?.project) throw new Error("工程版本不存在");
    const saved = readPersistedMetadata(JSON.stringify(version.project));
    const migrated = migrateProject(saved.parsed, saved.version);
    this.project = { ...createEmptyProject(), ...migrated, files: migrated.files || [] };
    this.invalidateOperations();
    for (const file of this.project.files) {
      const objectUrl = this.objectUrls.get(audioStorageKey(file));
      if (objectUrl) {
        file.objectUrl = objectUrl;
        file.resourceStatus = "ready";
      }
    }
    this.normalizeProjectState();
    this.refreshResourceStatus();
    this.history = [];
    this.future = [];
    this.pushHistory();
    this.emit({ history: false, persist: "immediate" });
    return this.getResourceDiagnostics();
  }

  restoreProjectSnapshot(snapshot, { replaceCurrentHistory = true } = {}) {
    if (!snapshot || typeof snapshot !== "object") throw new Error("无效的工程快照");
    if (Object.hasOwn(snapshot, "chordTrack")) validateChordTrack(snapshot.chordTrack);
    if (Object.hasOwn(snapshot, "songSections")) validateSongSections(snapshot.songSections);
    this.project = structuredClone(snapshot);
    if (replaceCurrentHistory) {
      const current = structuredClone(this.project);
      if (this.history.length) this.history[this.history.length - 1] = current;
      else this.history.push(current);
      this.future = [];
    }
    this.restoring = true;
    this.emit({ history: false });
    this.restoring = false;
    return true;
  }

  beginHistoryGroup() {
    if (this.restoring) return;
    this.historyGroupDepth += 1;
  }

  endHistoryGroup({ commit = true } = {}) {
    if (this.historyGroupDepth <= 0) return false;
    this.historyGroupDepth -= 1;
    if (this.historyGroupDepth > 0) return false;
    const changed = this.historyGroupDirty;
    this.historyGroupDirty = false;
    if (commit && changed && !this.restoring) {
      this.pushHistory();
      this.future = [];
    }
    return changed;
  }

  pushHistory() {
    const snapshot = structuredClone(this.project);
    const last = this.history[this.history.length - 1];
    if (last && JSON.stringify(last) === JSON.stringify(snapshot)) return;
    this.history.push(snapshot);
    if (this.history.length > 80) this.history.shift();
  }

  undo() {
    this.endHistoryGroup();
    if (this.history.length <= 1) return false;
    const current = this.history.pop();
    this.future.push(current);
    this.project = structuredClone(this.history[this.history.length - 1]);
    this.restoring = true;
    this.emit({ history: false });
    this.restoring = false;
    return true;
  }

  redo() {
    this.endHistoryGroup();
    const next = this.future.pop();
    if (!next) return false;
    this.project = structuredClone(next);
    this.history.push(structuredClone(next));
    this.restoring = true;
    this.emit({ history: false });
    this.restoring = false;
    return true;
  }

  persistMeta() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = 0;
    }
    try {
      this.assertPersistenceCurrent();
      const clone = structuredClone(this.project);
      const metadata = JSON.stringify(clone);
      localStorage.setItem(META_KEY, metadata);
      this.persistedMetadata = metadata;
      this.lastSavedAt = Date.now();
      this.saveError = "";
      this.setSaveState("saved");
      if (!this.lastVersionAt || this.lastSavedAt - this.lastVersionAt >= 60000) {
        try {
          this.createProjectVersion("自动保存");
        } catch {
          // 自动保存成功时，版本快照失败不应阻止工程继续工作。
        }
      }
      return true;
    } catch (error) {
      this.saveError = error?.message || "无法写入本地工程";
      this.setSaveState("error");
      return false;
    }
  }

  schedulePersist() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    try { this.assertPersistenceCurrent(); }
    catch (error) { this.saveTimer = 0; this.saveError = error.message; this.setSaveState("error"); return; }
    this.setSaveState("pending");
    this.saveTimer = setTimeout(() => {
      this.saveTimer = 0;
      this.persistMeta();
    }, 260);
  }

  flushAutoSave() {
    if (this.saveTimer) this.persistMeta();
  }

  setSaveState(state) {
    this.saveState = state;
    const payload = { state, lastSavedAt: this.lastSavedAt, error: this.saveError };
    for (const fn of this.saveListeners) fn(payload);
  }

  async load() {
    this.invalidateOperations();
    this.loadWarnings = [];
    this.persistenceBlocked = "";
    try {
      const raw = localStorage.getItem(META_KEY);
      this.persistedMetadata = raw;
      if (raw !== null) {
        const { parsed, version } = readPersistedMetadata(raw);
        this.project = { ...createEmptyProject(), ...migrateProject(parsed, version) };
      }
      this.normalizeProjectState();
    } catch (error) {
      this.project = createEmptyProject();
      this.persistenceBlocked = "本地工程快照无法读取，已停止自动写入；请从工程菜单恢复本地版本或导入备份";
      for (const version of this.versionHistory) {
        try {
          const saved = readPersistedMetadata(JSON.stringify(version.project));
          this.project = { ...createEmptyProject(), ...migrateProject(saved.parsed, saved.version) };
          this.normalizeProjectState();
          this.loadWarnings.push("已加载最近有效的本地版本供检查，尚未覆盖原工程；请确认后恢复该版本或导入备份");
          break;
        }
        catch { this.project = createEmptyProject(); }
      }
      this.loadWarnings.push(`${this.persistenceBlocked}。原始快照未覆盖：${error?.message || "数据格式错误"}`);
      this.saveError = this.persistenceBlocked;
      this.setSaveState("error");
    }
    for (const f of this.project.files) {
      let blob;
      try { blob = await idbGet(audioStorageKey(f)); }
      catch { this.loadWarnings.push(`素材存储暂不可读：${f.name || f.id}，请保留浏览器数据并重试`); }
      if (blob) {
        const url = URL.createObjectURL(blob);
        this.objectUrls.set(audioStorageKey(f), url);
        f.objectUrl = url;
        f.resourceStatus = "ready";
      } else {
        delete f.objectUrl;
        f.resourceStatus = "missing";
      }
    }
    this.normalizeProjectState();
    const resources = this.refreshResourceStatus();
    if (resources.missingFiles.length) {
      this.loadWarnings.push(`有 ${resources.missingFiles.length} 个音频素材缺失，相关片段无法播放或导出`);
    }
    this.history = [];
    this.future = [];
    this.pushHistory();
    this.emit({ history: false, persist: false });
  }

  async exportProjectBundle() {
    const resources = this.getResourceDiagnostics();
    if (!resources.ok) {
      throw new Error(`工程素材缺失：${resources.missingFiles.map((file) => file.name).join("、")}。请重新导入后再导出`);
    }
    const sourceProject = this.project;
    const snapshot = structuredClone(sourceProject);
    const signature = JSON.stringify(sourceProject);
    const project = sanitizeProjectForExport(snapshot, { portable: true });
    const files = [];
    for (const file of snapshot.files) {
      const blob = await idbGet(audioStorageKey(file));
      if (!blob) throw new Error(`素材缺失：${file.name || file.id}`);
      files.push({
        id: file.id,
        name: file.name,
        source: file.source,
        durationSec: file.durationSec,
        sunoTrackId: file.sunoTrackId || "",
        sunoTaskId: file.sunoTaskId || "",
        sunoRequestId: file.sunoRequestId || "",
        sunoTitle: file.sunoTitle || "",
        sunoLyrics: file.sunoLyrics || "",
        sunoStyle: file.sunoStyle || "",
        ...pickGenerationMetadata(file),
        musicAnalysis: normalizeMusicAnalysis(file.musicAnalysis),
        mimeType: blob.type || "application/octet-stream",
        audioBase64: await blobToBase64(blob),
      });
    }
    if (this.project !== sourceProject || JSON.stringify(this.project) !== signature) throw new Error("工程在备份期间发生变化，请停止编辑后重新保存；未输出不一致的工程文件");
    return {
      format: "ChatDawProject",
      version: PROJECT_SCHEMA_VERSION,
      schemaVersion: PROJECT_SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      project,
      files,
    };
  }

  async importProjectBundle(bundle) {
    if (this.projectImportActive) throw new Error("已有工程导入或恢复正在进行");
    this.projectImportActive = true;
    const revision = this.revision;
    const previousProject = this.project;
    const urls = new Map();
    let entries = [];
    let committed = false;
    try {
      const version = validateProjectBundle(bundle, PROJECT_SCHEMA_VERSION);
      const media = await prepareBundleMedia(bundle.files);
      const candidate = Object.create(ProjectStore.prototype);
      candidate.objectUrls = urls;
      candidate.project = { ...createEmptyProject(), ...migrateProject(bundle.project, version), files: [] };
      for (const { item, blob, durationSec, storageKey } of media) {
        const objectUrl = URL.createObjectURL(blob);
        urls.set(storageKey, objectUrl);
        candidate.project.files.push({
          id: item.id, storageKey, objectUrl, durationSec,
          name: item.name || item.id,
          source: item.source || "工程导入",
          sunoTrackId: item.sunoTrackId || "",
          sunoTaskId: item.sunoTaskId || "",
          sunoRequestId: item.sunoRequestId || "",
          sunoTitle: item.sunoTitle || "",
          sunoLyrics: item.sunoLyrics || "",
          sunoStyle: item.sunoStyle || "",
          ...pickGenerationMetadata(item),
          musicAnalysis: normalizeMusicAnalysis(item.musicAnalysis),
        });
      }
      candidate.normalizeProjectState();
      if (!candidate.refreshResourceStatus().ok) throw new Error("工程素材引用不完整");
      const metadata = JSON.stringify(candidate.project);
      entries = media.map(({ storageKey, blob }) => ({ key: storageKey, blob }));
      await idbPutBatch(entries);
      this.commitPreparedProject(candidate.project, urls, { revision, previousProject, metadata, allowRecovery: true });
      committed = true;
      await this.releaseUnusedAudio();
      return { warnings: this.getLoadWarnings() };
    } finally {
      this.projectImportActive = false;
      if (!committed) {
        for (const url of urls.values()) URL.revokeObjectURL(url);
        await idbDeleteBatch(entries.map(entry => entry.key)).catch(() => {});
      }
    }
  }

  commitPreparedProject(project, urls, { revision, previousProject, metadata = JSON.stringify(project), resetVersions = false, preserveHistory = false, preserveOperations = false, allowRecovery = false }) {
    if (revision !== this.revision || previousProject !== this.project) throw new Error("工程在导入期间发生变化，已保留当前编辑，请重新尝试");
    this.assertPersistenceCurrent({ allowRecovery });
    if (this.persistenceBlocked && typeof this.persistedMetadata === "string") localStorage.setItem(RECOVERY_META_KEY, this.persistedMetadata);
    // New immutable blob keys are ready; only this synchronous metadata write publishes the replacement.
    localStorage.setItem(META_KEY, metadata);
    this.persistedMetadata = metadata;
    this.persistenceBlocked = "";
    if (!preserveOperations) this.invalidateOperations();
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = 0;
    if (preserveHistory) this.pushHistory();
    this.project = project;
    for (const [key, url] of urls) this.objectUrls.set(key, url);
    if (!preserveHistory) this.history = [];
    this.future = [];
    this.historyGroupDepth = 0;
    this.historyGroupDirty = false;
    if (!preserveOperations) this.loadWarnings = [];
    this.lastSavedAt = Date.now();
    this.saveError = "";
    this.refreshResourceStatus();
    this.pushHistory();
    try {
      const versions = resetVersions ? [] : [
        makeProjectVersion(project, revision + 1, "工程恢复点"),
        makeProjectVersion(previousProject, revision, "切换前恢复点"),
        ...this.versionHistory,
      ].slice(0, 20);
      localStorage.setItem(VERSION_META_KEY, JSON.stringify(versions));
      this.versionHistory = versions;
      this.lastVersionAt = versions[0]?.createdAt || 0;
    } catch { this.loadWarnings.push("工程已保存，但本机版本记录未能更新，原版本仍保留"); }
    try { this.setSaveState("saved"); this.emit({ history: false, persist: false }); }
    catch { this.loadWarnings.push("工程已保存，但部分界面未刷新，请重新加载页面"); }
  }

  async releaseUnusedAudio() {
    const kept = new Set([
      ...this.project.files,
      ...this.versionHistory.flatMap(version => version.project?.files || []),
      ...this.history.flatMap(project => project.files || []),
      ...this.future.flatMap(project => project.files || []),
    ].map(audioStorageKey));
    for (const keys of this.operationAssets.values()) for (const key of keys) kept.add(key);
    const obsolete = [...this.objectUrls.keys()].filter(key => !kept.has(key));
    try {
      await idbDeleteBatch(obsolete);
      for (const key of obsolete) {
        URL.revokeObjectURL(this.objectUrls.get(key));
        this.objectUrls.delete(key);
      }
    } catch { this.loadWarnings.push("工程已保存，但旧音频缓存未能清理"); }
  }

  retainOperationAssets(operationId, files) {
    if (this.operationAssets.has(operationId)) throw new Error("操作音频记录重复");
    this.operationAssets.set(operationId, new Set(files.map(audioStorageKey)));
  }

  invalidateOperations() { this.operationEpoch += 1; this.operationAssets.clear(); }

  releaseOperationAssets(operationId) { this.operationAssets.delete(operationId); }

  hasOperationAssets(operationId, files) {
    const keys = this.operationAssets.get(operationId);
    return Boolean(keys && files.every(file => keys.has(audioStorageKey(file)) && this.objectUrls.get(audioStorageKey(file)) === file.objectUrl));
  }

  async validateOperationAssets(operationId, files) {
    if (!this.hasOperationAssets(operationId, files)) throw new Error("操作音频缓存已释放");
    for (const file of files) {
      const blob = await idbGet(audioStorageKey(file));
      if (!blob?.size) throw new Error("操作音频数据已丢失，未恢复缺失素材");
    }
    if (!this.hasOperationAssets(operationId, files)) throw new Error("操作音频缓存已变化");
  }

  async restoreProjectVersionWithMedia(versionId) {
    if (this.projectImportActive) throw new Error("已有工程导入或恢复正在进行");
    const version = this.versionHistory.find(item => item.id === versionId);
    if (!version?.project) throw new Error("工程版本不存在");
    this.projectImportActive = true;
    const revision = this.revision, previousProject = this.project, urls = new Map();
    let committed = false;
    try {
      const candidate = Object.create(ProjectStore.prototype);
      const saved = readPersistedMetadata(JSON.stringify(version.project));
      candidate.project = { ...createEmptyProject(), ...migrateProject(saved.parsed, saved.version) };
      candidate.objectUrls = new Map(this.objectUrls);
      for (const file of candidate.project.files || []) {
        const key = audioStorageKey(file);
        if (!candidate.objectUrls.has(key)) {
          const blob = await idbGet(key);
          if (!blob) throw new Error(`版本素材缺失：${file.name || file.id}`);
          const url = URL.createObjectURL(blob);
          candidate.objectUrls.set(key, url);
          urls.set(key, url);
        }
        file.objectUrl = candidate.objectUrls.get(key);
      }
      candidate.normalizeProjectState();
      if (!candidate.refreshResourceStatus().ok) throw new Error("版本素材引用不完整");
      this.commitPreparedProject(candidate.project, urls, { revision, previousProject, allowRecovery: true });
      committed = true;
      return this.getResourceDiagnostics();
    } finally {
      this.projectImportActive = false;
      if (!committed) for (const url of urls.values()) URL.revokeObjectURL(url);
    }
  }

  getPublicState() {
    const p = this.project;
    const latestGeneratedFile = p.files.find(file => file.source === "suno" || file.generationProvider === "yinchao" || file.sunoTaskId || file.sunoRequestId || file.sunoTrackId);
    return {
      schemaVersion: PROJECT_SCHEMA_VERSION,
      bpm: p.bpm,
      metronome: Boolean(p.metronome),
      snap: Boolean(p.snap),
      gridDivision: p.gridDivision,
      loop: p.loop ? { ...p.loop } : null,
      timeSelection: p.timeSelection ? { ...p.timeSelection } : null,
      midiRecording: normalizeMidiRecording(p.midiRecording),
      midiSync: normalizeMidiSync(p.midiSync),
      audioInput: normalizeAudioInputSettings(p.audioInput),
      timeSignature: p.timeSignature,
      tempoMap: structuredClone(p.tempoMap || []),
      timeSignatureMap: structuredClone(p.timeSignatureMap || []),
      ...(p.chordTrack ? { chordTrack: structuredClone(p.chordTrack) } : {}),
      ...(p.songSections ? { songSections: structuredClone(p.songSections) } : {}),
      selectedClipId: p.selectedClipId,
      selectedClipIds: p.selectedClipIds || [],
      selectedTrackId: p.selectedTrackId,
      master: {
        volume: p.master?.volume ?? 0.9,
        limiterEnabled: Boolean(p.master?.limiterEnabled),
        limiterCeilingDb: p.master?.limiterCeilingDb ?? -0.1,
        limiterRelease: p.master?.limiterRelease ?? 0.1,
      },
      returns: p.returns.map((returnTrack) => ({
        id: returnTrack.id,
        name: returnTrack.name,
        kind: "return",
        volume: returnTrack.volume,
        pan: returnTrack.pan,
        mute: Boolean(returnTrack.mute),
        effects: (returnTrack.effects || []).map((fx) => normalizeEffectInstance(fx)),
      })),
      tracks: p.tracks.map((t) => ({
        id: t.id,
        name: t.name,
        kind: t.kind,
        freezeState: t.freezeState?.status === "frozen" && t.freezeState.sourceTrack ? {
          version: 1,
          status: "frozen",
          renderedFileId: t.freezeState.renderedFileId || null,
          renderedClipId: t.freezeState.renderedClipId || null,
          createdAt: t.freezeState.createdAt || null,
          sourceRevision: Number(t.freezeState.sourceRevision) || 0,
          sourceTrack: structuredClone(t.freezeState.sourceTrack),
        } : undefined,
      busId: t.busId || null,
        instrumentConfig: t.kind === "midi" ? normalizeMidiInstrument(t.instrumentConfig, t.instrument) : undefined,
        midiChannel: t.kind === "midi" ? t.midiChannel : undefined,
        midiProgram: t.kind === "midi" ? t.midiProgram : undefined,
        midiBankMsb: t.kind === "midi" ? t.midiBankMsb : undefined,
        midiBankLsb: t.kind === "midi" ? t.midiBankLsb : undefined,
        midiEvents: t.kind === "midi" ? structuredClone(t.midiEvents || []) : undefined,
        midiRegions: t.kind === "midi" ? structuredClone(t.midiRegions || []) : undefined,
        selectedMidiRegionId: t.kind === "midi" ? t.selectedMidiRegionId || null : undefined,
        midiEditorView: t.kind === "midi" ? structuredClone(t.midiEditorView || { beatWidth: 48, rowHeight: 20, colorMode: "pitch" }) : undefined,
        selectedMidiNoteIds: t.kind === "midi" ? [...(t.selectedMidiNoteIds || [])] : undefined,
        selectedMidiEventId: t.kind === "midi" ? t.selectedMidiEventId || null : undefined,
        selectedTakeId: t.kind === "midi" ? t.selectedTakeId || null : undefined,
        externalAudioFileId: t.kind === "midi" ? t.externalAudioFileId || null : undefined,
        takeMode: t.kind === "midi" ? t.takeMode || "merge" : undefined,
        takes: t.kind === "midi" ? (t.takes || []).map((take) => ({
          id: take.id,
          name: take.name,
          startBeat: take.startBeat,
          endBeat: take.endBeat,
          active: Boolean(take.active),
          muted: Boolean(take.muted),
          hidden: Boolean(take.hidden),
          mergedFrom: Array.isArray(take.mergedFrom) ? take.mergedFrom : [],
        })) : undefined,
        midiNotes: t.kind === "midi" ? (t.midiNotes || []).map((note) => ({
          id: note.id,
          pitch: note.pitch,
          startBeat: note.startBeat,
          durationBeats: note.durationBeats,
          velocity: note.velocity,
          channel: note.channel,
          takeId: note.takeId || null,
        })) : undefined,
        volume: t.volume,
        pan: t.pan,
        mute: Boolean(t.mute),
        solo: Boolean(t.solo),
        effects: (t.effects || []).map((fx) => normalizeEffectInstance(fx)),
        automation: normalizeAutomation(t.automation),
        sends: normalizeSends(t.sends, p.returns),
        sidechain: normalizeSidechain(t.sidechain),
        clips: t.clips.map((c) => ({
          id: c.id,
          fileId: c.fileId,
          startBeat: c.startBeat,
          offsetSec: c.offsetSec,
          durationSec: c.durationSec,
          sourceDurationSec: c.sourceDurationSec,
          transientMarkers: Array.isArray(c.transientMarkers) ? structuredClone(c.transientMarkers) : [],
          fadeInSec: Number(c.fadeInSec) || 0,
          fadeOutSec: Number(c.fadeOutSec) || 0,
        })),
      })),
      files: p.files.map((f, index) => ({
        id: f.id,
        name: f.name,
        source: f.source,
        durationSec: f.durationSec,
        latest: index === 0,
        latestGenerated: f === latestGeneratedFile,
        resourceStatus: f.resourceStatus || (f.objectUrl ? "ready" : "missing"),
        musicAnalysis: normalizeMusicAnalysis(f.musicAnalysis),
      })),
    };
  }

  refreshResourceStatus() {
    const files = this.project.files || [];
    const references = new Map();
    const inspectTrack = (track, depth = 0) => {
      if (!track || depth > 4) return;
      const reference = (fileId, clipId = null) => {
        if (!fileId) return;
        const usages = references.get(fileId) || [];
        usages.push({ trackId: track.id, trackName: track.name, clipId });
        references.set(fileId, usages);
      };
      for (const clip of track.clips || []) {
        reference(clip.fileId, clip.id);
      }
      reference(track.externalAudioFileId);
      if (track.freezeState?.status === "frozen") {
        reference(track.freezeState.renderedFileId);
        inspectTrack(track.freezeState.sourceTrack, depth + 1);
      }
    };
    for (const track of this.project.tracks || []) inspectTrack(track);
    const missingFiles = files
      .filter((file) => !this.objectUrls.has(audioStorageKey(file)) && !file.objectUrl)
      .map((file) => ({
        id: file.id,
        name: file.name || file.id,
        source: file.source || "",
        usedBy: references.get(file.id) || [],
      }));
    const knownIds = new Set(files.map(file => file.id));
    for (const [id, usedBy] of references) {
      if (!knownIds.has(id)) missingFiles.push({ id, name: id, source: "", usedBy });
    }
    for (const file of files) {
      file.resourceStatus = missingFiles.some((item) => item.id === file.id) ? "missing" : "ready";
    }
    this.resourceDiagnostics = {
      ok: missingFiles.length === 0,
      missingFiles,
      referencedMissingFiles: missingFiles.filter((file) => file.usedBy.length),
    };
    return this.resourceDiagnostics;
  }

  getResourceDiagnostics() {
    return structuredClone(this.refreshResourceStatus());
  }

  getLoadWarnings() {
    return [...this.loadWarnings];
  }

  async addFileFromBlob(blob, { name, source = "import", metadata, ...options } = {}) {
    return (await this.addFilesFromBlobs([{ blob, name, source, metadata }], options))[0];
  }

  addFilesFromBlobs(entries, options = {}) {
    return importAudioBlobs(this, entries, options);
  }

  addFilesFromUrls(entries, options = {}) {
    return importAudioUrls(this, entries, options);
  }

  commitPreparedAssets(files, urls, { expectedProject, assertCurrent, onAssetsCommitted, prepareProjectPatch }) {
    assertCurrent();
    this.assertPersistenceCurrent();
    if (this.project !== expectedProject) throw new Error("工程已切换，素材未写入");
    const nextFiles = [...files.slice().reverse(), ...this.project.files];
    // Build related track changes before saving, without mutating the live project.
    const patch = prepareProjectPatch?.(files) || {};
    if (typeof patch !== "object" || Array.isArray(patch) || typeof patch.then === "function" || ["files", "id", "__proto__", "constructor", "prototype"].some(key => Object.hasOwn(patch, key))) throw new Error("素材关联修改必须是同步工程补丁");
    assertCurrent();
    if (prepareProjectPatch) {
      if (this.historyGroupDepth > 0) throw new Error("请结束当前编辑手势后重试素材写回");
      this.assertPersistenceCurrent();
    }
    const metadata = JSON.stringify({ ...this.project, ...patch, files: nextFiles });
    localStorage.setItem(META_KEY, metadata);
    this.persistedMetadata = metadata;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = 0;
    this.pushHistory();
    Object.assign(this.project, patch);
    this.project.files = nextFiles;
    for (const [key, url] of urls) this.objectUrls.set(key, url);
    try { onAssetsCommitted?.(files); }
    catch { this.loadWarnings.push("素材已保存，但未能记录按操作恢复信息"); }
    this.lastSavedAt = Date.now();
    this.saveError = "";
    try { this.setSaveState("saved"); }
    catch { this.loadWarnings.push("素材已保存，但保存状态界面未刷新"); }
    try { this.emit({ persist: false }); }
    catch { this.loadWarnings.push("素材已保存，但部分界面未刷新，请重新加载页面"); }
    if (this.project === expectedProject && (!this.lastVersionAt || this.lastSavedAt - this.lastVersionAt >= 60000)) {
      try { this.createProjectVersion("自动保存"); }
      catch { this.loadWarnings.push("素材已保存，但自动版本记录未更新"); }
    }
  }

  async relinkFileFromBlob(fileId, blob, { name } = {}) {
    if (this.projectImportActive) throw new Error("已有工程导入或恢复正在进行");
    if (!this.getResourceDiagnostics().missingFiles.some(file => file.id === fileId)) throw new Error("该素材未缺失，无需重新关联");
    if (!(blob instanceof Blob) || !blob.size) throw new Error("请选择有效音频文件");
    this.projectImportActive = true;
    const revision = this.revision, previousProject = this.project;
    const storageKey = `relink:${globalThis.crypto?.randomUUID?.() || uid("audio")}`;
    const urls = new Map();
    let committed = false;
    try {
      const durationSec = await readAudioDuration(blob);
      const original = this.getFile(fileId);
      const minimum = requiredAudioDuration(previousProject, fileId, Number(original?.durationSec) || 0);
      if (durationSec + 0.0001 < minimum) throw new Error(`所选音频长度不足，现有片段至少需要 ${minimum.toFixed(3)} 秒，未改变片段`);
      const objectUrl = URL.createObjectURL(blob);
      urls.set(storageKey, objectUrl);
      const project = structuredClone(previousProject);
      const file = {
        ...original, id: fileId, storageKey, objectUrl, durationSec, resourceStatus: "ready",
        name: original?.name || name || fileId, source: original?.source || "本机关联",
      };
      const index = project.files.findIndex(item => item.id === fileId);
      if (index < 0) project.files.push(file);
      else project.files[index] = file;
      await idbPut(storageKey, blob);
      this.commitPreparedProject(project, urls, { revision, previousProject, preserveHistory: true });
      committed = true;
      await this.releaseUnusedAudio();
      return { file: this.getFile(fileId), warnings: this.getLoadWarnings() };
    } finally {
      this.projectImportActive = false;
      if (!committed) {
        for (const url of urls.values()) URL.revokeObjectURL(url);
        await idbDel(storageKey).catch(() => {});
      }
    }
  }

  async addFileFromUrl(remoteUrl, { name, source = "suno", metadata, ...options } = {}) {
    return (await this.addFilesFromUrls([{ url: remoteUrl, name, source, metadata }], options))[0];
  }

  async removeFile(fileId) {
    this.project.files = this.project.files.filter((f) => f.id !== fileId);
    for (const t of this.project.tracks) {
      t.clips = t.clips.filter((c) => c.fileId !== fileId);
    }
    this.refreshResourceStatus();
    this.emit();
    await this.releaseUnusedAudio();
  }

  getFile(fileId) {
    return this.project.files.find((f) => f.id === fileId) || null;
  }

  findClip(clipId) {
    for (const t of this.project.tracks) {
      const c = t.clips.find((x) => x.id === clipId);
      if (c) return { track: t, clip: c };
    }
    return null;
  }

  async createNewProject({ name = "未命名工程", emptyTracks = true } = {}) {
    if (this.projectImportActive) throw new Error("已有工程导入或恢复正在进行");
    const next = createEmptyProject();
    next.name = String(name || "未命名工程").trim() || "未命名工程";
    if (emptyTracks) {
      next.allowEmptyTracks = true;
      next.tracks = [];
      next.selectedTrackId = null;
      next.selectedClipId = null;
      next.selectedClipIds = [];
    }
    this.commitPreparedProject(next, new Map(), {
      revision: this.revision, previousProject: this.project, resetVersions: true, allowRecovery: true,
    });
    await this.releaseUnusedAudio();
    return this.getProjectSnapshot();
  }

  async clearCurrentAudio() {
    this.invalidateOperations();
    for (const file of this.project.files || []) {
      const key = audioStorageKey(file);
      const url = this.objectUrls.get(key);
      if (url) URL.revokeObjectURL(url);
      await idbDel(key).catch(() => {});
      this.objectUrls.delete(key);
    }
  }

  normalizeProjectState() {
    if (Object.hasOwn(this.project, "chordTrack")) this.project.chordTrack = validateChordTrack(this.project.chordTrack);
    if (Object.hasOwn(this.project, "songSections")) this.project.songSections = validateSongSections(this.project.songSections);
    const defaults = createEmptyProject();
    this.project.schemaVersion = PROJECT_SCHEMA_VERSION;
    if (typeof this.project.id !== "string" || !this.project.id.trim()) this.project.id = defaults.id;
    this.project.name = this.project.name || defaults.name;
    this.project.master = {
      ...defaults.master,
      ...(this.project.master || {}),
    };
    this.project.master.volume = Math.max(0, Math.min(1, Number(this.project.master.volume) || 0));
    this.project.master.limiterEnabled = Boolean(this.project.master.limiterEnabled);
    this.project.master.limiterCeilingDb = Math.max(-6, Math.min(-0.01, Number(this.project.master.limiterCeilingDb) || -0.1));
    this.project.master.limiterRelease = Math.max(0.01, Math.min(1, Number(this.project.master.limiterRelease) || 0.1));
    this.project.returns = normalizeReturns(this.project.returns);
    const gridValues = [1, 0.5, 0.25, 0.125, 0.0625];
    this.project.gridDivision = gridValues.includes(Number(this.project.gridDivision))
      ? Number(this.project.gridDivision)
      : defaults.gridDivision;
    const loop = this.project.loop || {};
    const loopStart = Math.max(0, Number(loop.startBeat) || 0);
    const loopEnd = Math.max(loopStart + this.project.gridDivision, Number(loop.endBeat) || defaults.loop.endBeat);
    this.project.loop = {
      enabled: Boolean(loop.enabled),
      startBeat: loopStart,
      endBeat: loopEnd,
    };
    const selection = this.project.timeSelection || {};
    const selectionStart = Math.max(0, Number(selection.startBeat) || 0);
    const selectionEnd = Math.max(selectionStart + this.project.gridDivision, Number(selection.endBeat) || selectionStart + 4);
    this.project.timeSelection = {
      enabled: Boolean(selection.enabled),
      startBeat: selectionStart,
      endBeat: selectionEnd,
      scope: selection.scope === "track" && typeof selection.trackId === "string" ? "track" : "all",
      trackId: selection.scope === "track" && typeof selection.trackId === "string" ? selection.trackId : null,
    };
    this.project.tempoMap = normalizeTempoMap(this.project.tempoMap, this.project.bpm);
    this.project.bpm = this.project.tempoMap[0]?.bpm || defaults.bpm;
    this.project.timeSignatureMap = normalizeTimeSignatureMap(this.project.timeSignatureMap, this.project.timeSignature);
    this.project.timeSignature = [this.project.timeSignatureMap[0].numerator, this.project.timeSignatureMap[0].denominator];
    this.project.metronome = Boolean(this.project.metronome);
    this.project.midiRecording = normalizeMidiRecording(this.project.midiRecording);
    this.project.midiSync = normalizeMidiSync(this.project.midiSync);
    this.project.audioInput = normalizeAudioInputSettings(this.project.audioInput);
    this.project.files = (Array.isArray(this.project.files) ? this.project.files : [])
      .filter((file) => file && typeof file === "object")
      .map((file) => ({
        ...file,
        id: file.id || uid("f"),
        name: file.name || "未命名素材",
        source: file.source || "本机导入",
        durationSec: Math.max(0, Number(file.durationSec) || 0),
        musicAnalysis: normalizeMusicAnalysis(file.musicAnalysis),
      }));
    this.project.pxPerBeat = Math.max(2.5, Math.min(180, Number(this.project.pxPerBeat) || defaults.pxPerBeat));
    this.project.trackHeight = Math.max(76, Math.min(220, Number(this.project.trackHeight) || defaults.trackHeight));
    this.project.tracks = Array.isArray(this.project.tracks) && (this.project.tracks.length || this.project.allowEmptyTracks === true)
      ? this.project.tracks
      : defaults.tracks;
    for (const track of this.project.tracks) {
      track.id = track.id || uid("t");
      track.kind = track.kind === "midi" || track.kind === "bus" ? track.kind : "audio";
      if (track.kind === "midi") {
        track.instrument = track.instrument || "synth";
        track.instrumentConfig = normalizeMidiInstrument(track.instrumentConfig, track.instrument);
        track.midiChannel = Math.max(0, Math.min(15, Math.round(Number(track.midiChannel) || 0)));
        track.midiProgram = track.midiProgram !== null && track.midiProgram !== "" && Number.isFinite(Number(track.midiProgram))
          ? Math.max(0, Math.min(127, Math.round(Number(track.midiProgram))))
          : null;
        track.midiBankMsb = track.midiBankMsb !== null && track.midiBankMsb !== "" && Number.isFinite(Number(track.midiBankMsb))
          ? Math.max(0, Math.min(127, Math.round(Number(track.midiBankMsb))))
          : null;
        track.midiBankLsb = track.midiBankLsb !== null && track.midiBankLsb !== "" && Number.isFinite(Number(track.midiBankLsb))
          ? Math.max(0, Math.min(127, Math.round(Number(track.midiBankLsb))))
          : null;
        track.midiEvents = normalizeMidiEvents(track.midiEvents, track.midiChannel);
        track.selectedMidiNoteIds = Array.isArray(track.selectedMidiNoteIds) ? track.selectedMidiNoteIds.map(String) : [];
        track.selectedMidiEventId = track.selectedMidiEventId || null;
        track.midiEditorView = {
          beatWidth: Math.max(12, Math.min(240, Number(track.midiEditorView?.beatWidth) || 48)),
          rowHeight: Math.max(12, Math.min(36, Number(track.midiEditorView?.rowHeight) || 20)),
          colorMode: ["pitch", "track", "velocity", "channel"].includes(track.midiEditorView?.colorMode) ? track.midiEditorView.colorMode : "pitch",
        };
        track.selectedTakeId = track.selectedTakeId || null;
        track.externalAudioFileId = track.externalAudioFileId || null;
        track.takeMode = ["merge", "replace", "loop"].includes(track.takeMode) ? track.takeMode : "merge";
        track.takes = Array.isArray(track.takes)
          ? track.takes.map((take, index) => ({
              id: take.id || uid("take"),
              name: take.name || `Take ${index + 1}`,
              startBeat: Math.max(0, Number(take.startBeat) || 0),
              endBeat: Math.max(0, Number(take.endBeat) || 0),
              active: Boolean(take.active),
              muted: Boolean(take.muted),
              hidden: Boolean(take.hidden),
              mergedFrom: Array.isArray(take.mergedFrom) ? take.mergedFrom.filter(Boolean) : [],
            }))
          : [];
        if (track.selectedTakeId && !track.takes.some((take) => take.id === track.selectedTakeId)) track.selectedTakeId = null;
      }
      track.name = track.name || "音轨";
      track.volume = clampNumber(track.volume, 0, 1, 0.85);
      track.pan = Math.max(-1, Math.min(1, Number(track.pan) || 0));
      track.mute = Boolean(track.mute);
      track.solo = Boolean(track.solo);
      track.effects = (track.effects || []).map((fx) =>
        normalizeEffectInstance(fx)
      );
      track.automation = normalizeAutomation(track.automation);
      track.sends = normalizeSends(track.sends, this.project.returns);
      track.sidechain = normalizeSidechain(track.sidechain);
      track.busId = track.busId || null;
      track.clips = Array.isArray(track.clips) ? track.clips : [];
      for (const clip of track.clips) {
        clip.id = clip.id || uid("c");
        clip.startBeat = Math.max(0, Number(clip.startBeat) || 0);
        const file = this.getFile(clip.fileId);
        const fallbackDuration = Math.max(0, Number(clip.offsetSec) || 0) + (Number(clip.sourceDurationSec) || Number(clip.durationSec) || 0.05);
        const maxDuration = Math.max(0.05, Number(file?.durationSec) || fallbackDuration);
        clip.offsetSec = Math.max(0, Math.min(Math.max(0, maxDuration - 0.05), Number(clip.offsetSec) || 0));
        const maxSourceDuration = Math.max(0.05, maxDuration - clip.offsetSec);
        clip.sourceDurationSec = Math.max(0.05, Math.min(maxSourceDuration, Number(clip.sourceDurationSec) || Number(clip.durationSec) || maxSourceDuration));
        const minTimelineDuration = clip.sourceDurationSec / 4;
        const maxTimelineDuration = clip.sourceDurationSec * 4;
        clip.durationSec = Math.max(minTimelineDuration, Math.min(maxTimelineDuration, Number(clip.durationSec) || clip.sourceDurationSec));
        clip.transientMarkers = (Array.isArray(clip.transientMarkers) ? clip.transientMarkers : [])
          .map((marker) => ({
            timeSec: Math.max(0, Math.min(maxDuration, Number(marker?.timeSec) || 0)),
            strength: Math.max(0, Number(marker?.strength) || 0),
          }))
          .sort((left, right) => left.timeSec - right.timeSec)
          .slice(0, 96);
        clip.fadeInSec = Math.max(0, Math.min(clip.durationSec * 0.5, Number(clip.fadeInSec) || 0));
        clip.fadeOutSec = Math.max(0, Math.min(clip.durationSec * 0.5, Number(clip.fadeOutSec) || 0));
      }
      track.freezeState = track.freezeState?.status === "frozen" && track.freezeState.sourceTrack
        ? {
            version: 1,
            status: "frozen",
            renderedFileId: track.freezeState.renderedFileId || null,
            renderedClipId: track.freezeState.renderedClipId || null,
            createdAt: track.freezeState.createdAt || null,
            sourceRevision: Number(track.freezeState.sourceRevision) || 0,
            sourceTrack: structuredClone(track.freezeState.sourceTrack),
          }
        : null;
      track.midiNotes = Array.isArray(track.midiNotes)
        ? track.midiNotes.map((note) => ({
            id: note.id || uid("note"),
            pitch: Math.max(0, Math.min(127, Math.round(Number(note.pitch) || 60))),
            startBeat: Math.max(0, Number(note.startBeat) || 0),
            durationBeats: Math.max(0.0625, Number(note.durationBeats) || 0.5),
            velocity: Math.max(0, Math.min(1, Number(note.velocity) || 0.85)),
            channel: Math.max(0, Math.min(15, Math.round(Number(note.channel ?? track.midiChannel) || 0))),
            takeId: note.takeId || null,
          }))
        : [];
      if (track.kind === "midi") {
        normalizeMidiRegions(track);
        const noteIds = new Set(track.midiNotes.map((note) => note.id));
        track.selectedMidiNoteIds = track.selectedMidiNoteIds.filter((id) => noteIds.has(id));
        if (track.selectedMidiEventId && !track.midiEvents.some((event) => event.id === track.selectedMidiEventId)) track.selectedMidiEventId = null;
      }
    }
    const busIds = new Set(this.project.tracks.filter((track) => track.kind === "bus").map((track) => track.id));
    const trackIds = new Set(this.project.tracks.map((track) => track.id));
    for (const track of this.project.tracks) {
      if (track.busId && (!busIds.has(track.busId) || track.busId === track.id || hasBusCycle(this.project.tracks, track.id))) track.busId = null;
      track.sidechain.sources = (track.sidechain.sources || []).filter((source) => source.trackId && trackIds.has(source.trackId) && source.trackId !== track.id);
      track.sidechain.sourceTrackId = track.sidechain.sources[0]?.trackId || null;
      track.sidechain.enabled = Boolean(track.sidechain.enabled && track.sidechain.sources.length);
    }
    this.project.selectedClipIds = Array.isArray(this.project.selectedClipIds)
      ? this.project.selectedClipIds.filter((id) => this.findClip(id))
      : [];
    if (this.project.selectedClipId && !this.project.selectedClipIds.includes(this.project.selectedClipId)) {
      this.project.selectedClipIds = [this.project.selectedClipId];
    }
    if (!this.project.selectedClipId && this.project.selectedClipIds.length) {
      this.project.selectedClipId = this.project.selectedClipIds[0];
    }
    if (!this.project.selectedTrackId || !this.project.tracks.some((t) => t.id === this.project.selectedTrackId)) {
      this.project.selectedTrackId = this.project.tracks[0]?.id || null;
    }
  }
}

function hasBusCycle(tracks, trackId, startBusId = tracks.find((item) => item.id === trackId)?.busId) {
  const visited = new Set();
  let currentId = startBusId || null;
  while (currentId) {
    if (currentId === trackId || visited.has(currentId)) return true;
    visited.add(currentId);
    currentId = tracks.find((item) => item.id === currentId)?.busId || null;
  }
  return false;
}

function normalizeAutomation(automation = {}) {
  return {
    volume: normalizeAutomationPoints(automation.volume, 0, 1),
    pan: normalizeAutomationPoints(automation.pan, -1, 1),
    plugins: normalizePluginAutomation(automation.plugins),
  };
}

function normalizePluginAutomation(plugins = {}) {
  const normalized = {};
  for (const [effectId, params] of Object.entries(plugins || {})) {
    normalized[effectId] = {};
    for (const [paramId, points] of Object.entries(params || {})) {
      normalized[effectId][paramId] = normalizeAutomationPoints(points, -Infinity, Infinity);
    }
  }
  return normalized;
}

function normalizeReturns(returns) {
  const source = Array.isArray(returns) && returns.length ? returns : createDefaultReturns();
  return source.map((returnTrack, index) => ({
    id: returnTrack.id || (index === 0 ? "return-reverb" : uid("return")),
    kind: "return",
    name: returnTrack.name || `Return ${index + 1}`,
    volume: clampNumber(returnTrack.volume, 0, 1, 0.9),
    pan: Math.max(-1, Math.min(1, Number(returnTrack.pan) || 0)),
    mute: Boolean(returnTrack.mute),
    solo: Boolean(returnTrack.solo),
    effects: Array.isArray(returnTrack.effects) ? returnTrack.effects.map((fx) => normalizeEffectInstance(fx)) : [],
    automation: normalizeAutomation(returnTrack.automation),
  }));
}

function normalizeSends(sends = {}, returns = []) {
  const source = sends && typeof sends === "object" ? sends : {};
  return Object.fromEntries(returns.map((returnTrack, index) => {
    const legacy = index === 0 && returnTrack.id === "return-reverb" ? source.reverb : undefined;
    const value = source[returnTrack.id] ?? legacy ?? 0;
    return [returnTrack.id, Math.max(0, Math.min(1, Number(value) || 0))];
  }));
}

function normalizeSidechain(sidechain = {}) {
  const rawAmount = Number(sidechain?.amount);
  const rawAttack = Number(sidechain?.attack);
  const rawRelease = Number(sidechain?.release);
  const rawSources = Array.isArray(sidechain?.sources) && sidechain.sources.length
    ? sidechain.sources
    : sidechain?.sourceTrackId ? [{ trackId: sidechain.sourceTrackId, weight: 1 }] : [];
  const seen = new Set();
  const sources = rawSources.map((item) => {
    const trackId = typeof item === "string" ? item : item?.trackId || item?.sourceTrackId;
    const weight = typeof item === "string" ? 1 : Number(item?.weight);
    return {
      trackId: trackId || null,
      weight: Math.max(0, Math.min(1, Number.isFinite(weight) ? weight : 1)),
    };
  }).filter((item) => {
    if (!item.trackId || seen.has(item.trackId)) return false;
    seen.add(item.trackId);
    return true;
  });
  const rawEq = sidechain?.eq && typeof sidechain.eq === "object" ? sidechain.eq : {};
  const lowCutHz = Math.max(20, Math.min(19990, Number.isFinite(Number(rawEq.lowCutHz)) ? Number(rawEq.lowCutHz) : 20));
  const highCutHz = Math.max(lowCutHz + 10, Math.min(20000, Number.isFinite(Number(rawEq.highCutHz)) ? Number(rawEq.highCutHz) : 20000));
  return {
    enabled: Boolean(sidechain?.enabled && sources.length),
    mode: sidechain?.mode === "plugin-aux" ? "plugin-aux" : "ducking",
    sourceTrackId: sources[0]?.trackId || sidechain?.sourceTrackId || null,
    sources,
    targetEffectId: typeof sidechain?.targetEffectId === "string" && sidechain.targetEffectId ? sidechain.targetEffectId : null,
    amount: Math.max(0, Math.min(1, Number.isFinite(rawAmount) ? rawAmount : 0.55)),
    sourceMode: sidechain?.sourceMode === "pre-fader" ? "pre-fader" : "post-fader",
    attack: Math.max(0.001, Math.min(1, Number.isFinite(rawAttack) ? rawAttack : 0.01)),
    release: Math.max(0.01, Math.min(2, Number.isFinite(rawRelease) ? rawRelease : 0.18)),
    eq: {
      enabled: Boolean(rawEq.enabled),
      lowCutHz,
      highCutHz,
    },
  };
}

function normalizeMidiRecording(settings = {}) {
  const start = Math.max(0, Number(settings?.punchStartBeat) || 0);
  const grid = 0.0625;
  const end = Math.max(start + grid, Number(settings?.punchEndBeat) || 16);
  return {
    punchEnabled: Boolean(settings?.punchEnabled),
    punchStartBeat: start,
    punchEndBeat: end,
    preRollBeats: Math.max(0, Math.min(16, Number(settings?.preRollBeats) || 0)),
    overdub: settings?.overdub !== false,
  };
}

function readPersistedMetadata(raw) {
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("工程快照结构无效");
  const version = Number(parsed.schemaVersion ?? 1);
  if (!Number.isInteger(version) || version < 1 || version > PROJECT_SCHEMA_VERSION) throw new Error("工程快照版本不支持");
  if (["tracks", "files"].some(key => parsed[key] !== undefined && !Array.isArray(parsed[key]))) throw new Error("工程音轨或素材清单结构无效");
  if (Object.hasOwn(parsed, "chordTrack")) validateChordTrack(parsed.chordTrack);
  if (Object.hasOwn(parsed, "songSections")) validateSongSections(parsed.songSections);
  return { parsed, version };
}

function migrateProject(project, version) {
  const migrated = structuredClone(project || {});
  if (version < 2) {
    migrated.midiRecording = migrated.midiRecording || {
      punchEnabled: false,
      punchStartBeat: 0,
      punchEndBeat: 16,
      preRollBeats: 0,
      overdub: true,
    };
    for (const track of migrated.tracks || []) {
      if (track.kind !== "midi") continue;
      track.takeMode = track.takeMode || "merge";
      track.takes = Array.isArray(track.takes) ? track.takes : [];
    }
  }
  if (version < 3) {
    for (const track of migrated.tracks || []) {
      if (track.kind !== "midi") continue;
      track.instrumentConfig = track.instrumentConfig || {
        type: "builtin-synth",
        name: "内置合成器",
        waveform: "triangle",
      };
    }
  }
  if (version < 4) migrated.midiSync = normalizeMidiSync(migrated.midiSync);
  if (version < 5) {
    for (const track of migrated.tracks || []) {
      if (track.kind === "midi") track.externalAudioFileId = track.externalAudioFileId || null;
    }
  }
  if (version < 6) migrated.midiSync = normalizeMidiSync(migrated.midiSync);
  if (version < 7) {
    for (const track of migrated.tracks || []) track.sidechain = normalizeSidechain(track.sidechain);
  }
  if (version < 8) migrated.midiSync = normalizeMidiSync(migrated.midiSync);
  if (version < 9) migrated.audioInput = normalizeAudioInputSettings(migrated.audioInput);
  if (version < 10) {
    migrated.tempoMap = normalizeTempoMap(migrated.tempoMap, migrated.bpm);
    migrated.timeSignatureMap = normalizeTimeSignatureMap(migrated.timeSignatureMap, migrated.timeSignature);
    for (const track of migrated.tracks || []) {
      if (track.kind !== "midi") continue;
      track.midiEvents = normalizeMidiEvents(track.midiEvents, track.midiChannel);
      track.selectedMidiNoteIds = [];
      track.selectedMidiEventId = null;
    }
  }
  if (version < 11) {
    for (const track of migrated.tracks || []) {
      if (track.kind !== "midi") continue;
      track.midiNotes = Array.isArray(track.midiNotes) ? track.midiNotes : [];
      track.midiEvents = Array.isArray(track.midiEvents) ? track.midiEvents : [];
      for (const note of track.midiNotes) note.id = note.id || uid("note");
      for (const event of track.midiEvents) event.id = event.id || uid("midi-event");
      track.midiEditorView = {
        beatWidth: 48,
        rowHeight: 20,
        colorMode: "track",
        ...(track.midiEditorView || {}),
      };
      normalizeMidiRegions(track);
    }
  }
  if (version < 12) {
    for (const track of migrated.tracks || []) {
      if (track.kind !== "midi") continue;
      track.midiEditorView = {
        beatWidth: 48,
        rowHeight: 20,
        ...(track.midiEditorView || {}),
        colorMode: "velocity",
      };
    }
  }
  if (version < 13) {
    for (const track of migrated.tracks || []) {
      if (track.kind !== "midi") continue;
      track.midiEditorView = {
        beatWidth: 48,
        rowHeight: 20,
        ...(track.midiEditorView || {}),
        colorMode: "pitch",
      };
    }
  }
  if (version < 15) {
    for (const track of migrated.tracks || []) {
      for (const clip of track.clips || []) {
        clip.sourceDurationSec = Number(clip.sourceDurationSec) || Number(clip.durationSec) || 0.05;
        clip.transientMarkers = Array.isArray(clip.transientMarkers) ? clip.transientMarkers : [];
      }
    }
  }
  if (version < 16) {
    for (const file of migrated.files || []) file.musicAnalysis = normalizeMusicAnalysis(file.musicAnalysis);
  }
  if (version < 17) {
    for (const file of migrated.files || []) file.musicAnalysis = normalizeMusicAnalysis(file.musicAnalysis);
  }
  migrated.schemaVersion = PROJECT_SCHEMA_VERSION;
  return migrated;
}

function normalizeTempoMap(items, fallbackBpm = 120) {
  const source = Array.isArray(items) && items.length ? items : [{ beat: 0, bpm: fallbackBpm }];
  const normalized = source.map((item) => ({
    beat: Math.max(0, Number(item?.beat) || 0),
    bpm: Math.max(1, Math.min(999, Number(item?.bpm) || Number(fallbackBpm) || 120)),
  })).sort((a, b) => a.beat - b.beat);
  if (normalized[0]?.beat !== 0) normalized.unshift({ beat: 0, bpm: Number(fallbackBpm) || 120 });
  return normalized.filter((item, index) => index === 0 || item.beat !== normalized[index - 1].beat);
}

function normalizeTimeSignatureMap(items, fallback = [4, 4]) {
  const source = Array.isArray(items) && items.length
    ? items
    : [{ beat: 0, numerator: fallback?.[0] || 4, denominator: fallback?.[1] || 4 }];
  const normalized = source.map((item) => ({
    beat: Math.max(0, Number(item?.beat) || 0),
    numerator: Math.max(1, Math.min(32, Math.round(Number(item?.numerator) || 4))),
    denominator: [1, 2, 4, 8, 16, 32].includes(Number(item?.denominator)) ? Number(item.denominator) : 4,
  })).sort((a, b) => a.beat - b.beat);
  if (normalized[0]?.beat !== 0) normalized.unshift({ beat: 0, numerator: fallback?.[0] || 4, denominator: fallback?.[1] || 4 });
  return normalized.filter((item, index) => index === 0 || item.beat !== normalized[index - 1].beat);
}

function normalizeMidiEvents(events, fallbackChannel = 0) {
  const allowed = new Set(["cc", "pitch-bend", "channel-pressure", "poly-aftertouch", "program-change"]);
  return (Array.isArray(events) ? events : []).filter((event) => allowed.has(event?.type)).map((event) => ({
    id: event.id || uid("midi-event"),
    type: event.type,
    beat: Math.max(0, Number(event.beat) || 0),
    channel: Math.max(0, Math.min(15, Math.round(Number(event.channel ?? fallbackChannel) || 0))),
    controller: event.type === "cc" ? Math.max(0, Math.min(127, Math.round(Number(event.controller) || 0))) : undefined,
    pitch: event.type === "poly-aftertouch" ? Math.max(0, Math.min(127, Math.round(Number(event.pitch) || 60))) : undefined,
    value: event.type === "pitch-bend"
      ? Math.max(-8192, Math.min(8191, Math.round(Number(event.value) || 0)))
      : Math.max(0, Math.min(127, Math.round(Number(event.value) || 0))),
  })).sort((a, b) => a.beat - b.beat);
}

function clampNumber(value, min, max, fallback) {
  const numeric = Number(value);
  return Math.max(min, Math.min(max, Number.isFinite(numeric) ? numeric : fallback));
}

function normalizeMusicAnalysis(analysis) {
  if (!analysis || typeof analysis !== "object") return null;
  const noteNames = new Set(["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]);
  const normalConfidence = (value) => Math.max(0, Math.min(1, Number(value) || 0));
  const mode = analysis.key?.mode === "minor" ? "minor" : "major";
  const tonic = noteNames.has(analysis.key?.tonic) ? analysis.key.tonic : "C";
  const tempoBpm = Math.max(30, Math.min(300, Number(analysis.tempo?.bpm) || 120));
  const chords = (Array.isArray(analysis.chords) ? analysis.chords : []).slice(0, 1600).map((chord) => {
    const startSec = Math.max(0, Number(chord?.startSec) || 0);
    const endSec = Math.max(startSec, Number(chord?.endSec) || startSec);
    const quality = chord?.quality === "minor" || chord?.quality === "major" ? chord.quality : "none";
    const root = noteNames.has(chord?.root) ? chord.root : null;
    const symbol = typeof chord?.symbol === "string" && chord.symbol.trim()
      ? chord.symbol.trim().slice(0, 16)
      : root ? `${root}${quality === "minor" ? "m" : ""}` : "N.C.";
    return {
      startSec,
      endSec,
      startAnalysisBeat: Number(chord?.startAnalysisBeat) || 0,
      endAnalysisBeat: Number(chord?.endAnalysisBeat) || 0,
      symbol,
      root,
      quality,
      confidence: normalConfidence(chord?.confidence),
    };
  });
  const candidates = (Array.isArray(analysis.keyCandidates) ? analysis.keyCandidates : []).slice(0, 6).map((candidate) => {
    const candidateMode = candidate?.mode === "minor" ? "minor" : "major";
    const candidateTonic = noteNames.has(candidate?.tonic) ? candidate.tonic : "C";
    return {
      tonic: candidateTonic,
      mode: candidateMode,
      label: typeof candidate?.label === "string" && candidate.label.trim() ? candidate.label.slice(0, 32) : `${candidateTonic} ${candidateMode === "minor" ? "小调" : "大调"}`,
      confidence: normalConfidence(candidate?.confidence),
    };
  });
  return {
    version: 1,
    provider: typeof analysis.provider === "string" ? analysis.provider.slice(0, 48) : "browser-local",
    analyzedAt: typeof analysis.analyzedAt === "string" ? analysis.analyzedAt : new Date().toISOString(),
    durationSec: Math.max(0, Number(analysis.durationSec) || 0),
    analyzedDurationSec: Math.max(0, Number(analysis.analyzedDurationSec) || Number(analysis.durationSec) || 0),
    ...normalizeMusicAnalysisInput(analysis.input),
    tempo: {
      bpm: tempoBpm,
      confidence: normalConfidence(analysis.tempo?.confidence),
      beatOffsetSec: Math.max(0, Number(analysis.tempo?.beatOffsetSec) || 0),
      source: analysis.tempo?.source === "manual" ? "manual" : "estimated",
    },
    meter: {
      numerator: Math.max(1, Math.min(32, Math.round(Number(analysis.meter?.numerator) || 4))),
      denominator: [1, 2, 4, 8, 16, 32].includes(Number(analysis.meter?.denominator)) ? Number(analysis.meter.denominator) : 4,
      confidence: normalConfidence(analysis.meter?.confidence),
      source: analysis.meter?.source === "estimated" ? "estimated" : "default",
    },
    key: {
      tonic,
      mode,
      label: typeof analysis.key?.label === "string" && analysis.key.label.trim() ? analysis.key.label.slice(0, 32) : `${tonic} ${mode === "minor" ? "小调" : "大调"}`,
      confidence: normalConfidence(analysis.key?.confidence),
    },
    keyCandidates: candidates,
    chords,
    summary: {
      chordCount: Math.max(0, Math.min(1600, Math.round(Number(analysis.summary?.chordCount) || chords.filter((chord) => chord.symbol !== "N.C.").length))),
      chordConfidence: normalConfidence(analysis.summary?.chordConfidence),
      dominantChords: (Array.isArray(analysis.summary?.dominantChords) ? analysis.summary.dominantChords : []).slice(0, 6).map((item) => ({
        symbol: typeof item?.symbol === "string" ? item.symbol.slice(0, 16) : "N.C.",
        durationSec: Math.max(0, Number(item?.durationSec) || 0),
      })),
    },
    editedAt: typeof analysis.editedAt === "string" ? analysis.editedAt : null,
    editSource: analysis.editSource === "manual" ? "manual" : null,
    warnings: (Array.isArray(analysis.warnings) ? analysis.warnings : []).filter((warning) => typeof warning === "string").slice(0, 12),
  };
}

function normalizeMusicAnalysisInput(input) {
  if (!input || !Number.isFinite(input.sampleRate) || input.sampleRate < 1000 || input.sampleRate > 768000
    || !Number.isInteger(input.channels) || input.channels < 1 || input.channels > 32
    || !Number.isSafeInteger(input.frames) || input.frames < 0
    || !Number.isFinite(input.sourceRms) || input.sourceRms < 0
    || !["average", "strongest-channel"].includes(input.downmix)) return {};
  const selectedChannel = input.downmix === "strongest-channel" ? input.selectedChannel : null;
  if (selectedChannel !== null && (!Number.isInteger(selectedChannel) || selectedChannel < 0 || selectedChannel >= input.channels)) return {};
  return { input: {
    sampleRate: input.sampleRate, channels: input.channels, frames: input.frames,
    sourceRms: input.sourceRms, dcRemoved: input.dcRemoved === true,
    downmix: input.downmix, selectedChannel,
  } };
}

function normalizeAutomationPoints(points = [], min, max) {
  return (Array.isArray(points) ? points : [])
    .map((point) => ({
      id: point.id || uid("auto"),
      beat: Math.max(0, Number(point.beat) || 0),
      value: Math.max(min, Math.min(max, Number(point.value) || 0)),
    }))
    .sort((a, b) => a.beat - b.beat);
}

function sanitizeProjectForExport(project, { portable = false } = {}) {
  const clone = structuredClone(project);
  clone.files = (clone.files || []).map(({ objectUrl, storageKey, ...file }) => portable ? file : { ...file, ...(storageKey ? { storageKey } : {}) });
  return clone;
}

function makeProjectVersion(project, revision, label) {
  return {
    id: uid("version"),
    label: String(label || "自动保存").slice(0, 80),
    createdAt: Date.now(),
    revision,
    project: sanitizeProjectForExport(project),
  };
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export { migrateProject, uid };
