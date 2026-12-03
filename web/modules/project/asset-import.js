import { uid } from "../foundation/id.js";
import { readAudioDuration } from "./bundle.js";
import { idbPutBatch, idbDeleteBatch } from "./storage.js";
import { pickGenerationMetadata } from "./generation-metadata.js";

const metadataKeys = ["sunoTrackId", "sunoTitle", "sunoLyrics", "sunoStyle", "sunoTaskId", "sunoRequestId"];

function scope(store, { signal, assertCurrent, expectedProject = store.project } = {}) {
  return () => {
    if (signal?.aborted) throw new DOMException("素材导入已取消", "AbortError");
    if (store.project !== expectedProject || store.projectImportActive) throw new Error("工程正在切换或已发生变化，旧任务未写入素材");
    assertCurrent?.();
  };
}

function validateEntries(entries) {
  if (!Array.isArray(entries) || !entries.length || entries.length > 128) throw new Error("一次素材导入需要 1 到 128 个文件");
}

export async function importAudioBlobs(store, entries, options = {}) {
  validateEntries(entries);
  const expectedProject = options.expectedProject || store.project;
  const assertCurrent = scope(store, { ...options, expectedProject });
  const batch = globalThis.crypto?.randomUUID?.() || uid("assets");
  const files = [], urls = new Map(), writes = [];
  let attemptedStorage = false, committed = false;
  try {
    assertCurrent();
    const ids = new Set(store.project.files.map(file => file.id));
    for (const [index, item] of entries.entries()) {
      assertCurrent();
      if (!(item?.blob instanceof Blob) || !item.blob.size) throw new Error("所选素材为空或不是有效文件");
      const durationSec = await readAudioDuration(item.blob);
      assertCurrent();
      let id;
      do { id = `f_${globalThis.crypto?.randomUUID?.() || uid("asset")}`; } while (ids.has(id));
      ids.add(id);
      const storageKey = `asset:${batch}:${index}`, objectUrl = URL.createObjectURL(item.blob);
      urls.set(storageKey, objectUrl);
      const metadata = Object.fromEntries(metadataKeys.filter(key => item.metadata?.[key] !== undefined).map(key => [key, String(item.metadata[key] ?? "")]));
      files.push({ ...metadata, ...pickGenerationMetadata(item.metadata), id, storageKey, name: String(item.name || id), source: String(item.source || "import"), durationSec, objectUrl, resourceStatus: "ready" });
      writes.push({ key: storageKey, blob: item.blob });
    }
    assertCurrent();
    attemptedStorage = true;
    await idbPutBatch(writes);
    assertCurrent();
    // Metadata publication and live-state update are synchronous, after all media is durable.
    store.commitPreparedAssets(files, urls, { expectedProject, assertCurrent, onAssetsCommitted: options.onAssetsCommitted, prepareProjectPatch: options.prepareProjectPatch });
    committed = true;
    return files;
  } finally {
    if (!committed) {
      for (const url of urls.values()) URL.revokeObjectURL(url);
      if (attemptedStorage) {
        try { await idbDeleteBatch(writes.map(entry => entry.key)); }
        catch { store.loadWarnings.push("取消的素材未加入工程，但暂存缓存清理失败，请稍后检查本机存储"); }
      }
    }
  }
}

export async function importAudioUrls(store, entries, options = {}) {
  validateEntries(entries);
  const expectedProject = options.expectedProject || store.project;
  const assertCurrent = scope(store, { ...options, expectedProject }), prepared = [];
  assertCurrent();
  for (const item of entries) {
    assertCurrent();
    if (typeof item?.url !== "string" || !item.url) throw new Error("素材缺少下载地址");
    const response = await fetch(`/api/fetch-audio?url=${encodeURIComponent(item.url)}`, { signal: options.signal });
    assertCurrent();
    if (!response.ok) throw new Error("下载音频失败");
    const blob = await response.blob();
    assertCurrent();
    prepared.push({ ...item, blob });
  }
  return importAudioBlobs(store, prepared, { ...options, expectedProject, assertCurrent });
}
