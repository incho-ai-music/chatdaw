/** Music submission receipts and resumable, whole-result delivery. */
import { checkTask, waitForTask } from "./task-control.js";
import { readMusicJobs, writeMusicJob, subscribeMusicJobs } from "./music-journal.js";
import { getMusicRevision } from "./provider.js";

export { subscribeMusicJobs };
const running = new Map();
const endpoint = requestId => `/api/music/jobs/${encodeURIComponent(requestId)}`;

function normalizeInput({ prompt, lyrics = "", style = "", instrumental = false, title = "", customMode } = {}) {
  const text = String(prompt || "").trim(), customLyrics = String(lyrics || "").trim();
  if (!text && !customLyrics) throw new Error("音乐生成需要创作要求或歌词");
  return { prompt: text === customLyrics ? "" : text, lyrics: customLyrics, style: String(style), instrumental: Boolean(instrumental), title: String(title), customMode: customMode === undefined ? Boolean(customLyrics) : Boolean(customMode) };
}

function scope(store, options) {
  const project = store.project;
  return () => {
    checkTask(options);
    if (store.project !== project) throw new Error("工程已切换，旧生成任务的素材未写入");
    store.assertPersistenceCurrent?.();
  };
}

export function listMusicJobs(store) {
  return readMusicJobs().filter(job => job.projectId === store.project.id && job.state !== "completed");
}

async function exclusive(requestId, run, signal) {
  if (globalThis.navigator?.locks) return navigator.locks.request(`chatdaw-music:${requestId}`, signal ? { signal } : {}, run);
  const previous = running.get(requestId) || Promise.resolve();
  const pending = previous.catch(() => {}).then(() => { checkTask({ signal }); return run(); });
  running.set(requestId, pending);
  try { return await pending; } finally { if (running.get(requestId) === pending) running.delete(requestId); }
}

export async function generateMusicViaProxy(store, input = {}, options = {}) {
  const assertCurrent = scope(store, options);
  assertCurrent();
  if (options.forceNew && options.confirmed !== true) throw new Error("另建音乐任务需要再次确认可能消耗额度");
  const normalized = normalizeInput(input);
  const revision = input.musicRevision ?? getMusicRevision();
  if (!revision) throw new Error("请先在右上角「音乐模型」保存 API 地址和 Key，再重新确认生成。");
  const projectId = store.ensureProjectIdentity();
  assertCurrent();
  const jobs = readMusicJobs();
  let job = jobs.find(item => item.requestId === options.requestId)
    || (!options.forceNew && jobs.find(item => item.projectId === projectId && item.version === 2 && item.revision === revision
      && item.state !== "completed" && JSON.stringify(item.input) === JSON.stringify(normalized)));
  if (job && (job.projectId !== projectId || job.revision !== revision || JSON.stringify(job.input) !== JSON.stringify(normalized))) throw new Error("原任务与当前工程、服务或创作要求不匹配");
  if (!job) {
    job = { version: 2, requestId: options.requestId || crypto.randomUUID(), projectId, revision, input: normalized, state: "prepared", createdAt: Date.now() };
    writeMusicJob(job);
  }
  return resumeMusicJob(store, job.requestId, { ...options, assertCurrent });
}

export async function restartMusicJob(store, requestId, options = {}) {
  scope(store, options)();
  if (options.confirmed !== true) throw new Error("另建音乐任务需要再次确认可能消耗额度");
  const job = readMusicJobs().find(item => item.requestId === requestId && item.projectId === store.project.id);
  if (!job) throw new Error("当前工程没有这个音乐任务");
  return generateMusicViaProxy(store, job.input, { ...options, forceNew: true, requestId: crypto.randomUUID() });
}

export async function resumeMusicJob(store, requestId, options = {}) {
  const assertCurrent = scope(store, options);
  assertCurrent();
  return exclusive(requestId, async () => {
    let job = readMusicJobs().find(item => item.requestId === requestId);
    if (!job || job.projectId !== store.project.id) throw new Error("当前工程没有这个音乐任务");
    const update = patch => { job = { ...job, ...patch }; writeMusicJob(job); };
    if (job.version !== 2) throw new Error("旧版任务不能在新版继续查询。请先到原服务核对，不会自动重新生成。");
    const route = endpoint(requestId);
    try {
      assertCurrent();
      if (!job.taskId) {
        let receipt;
        // Only a never-sent local record may submit directly. Other records consult the proxy first.
        if (job.state !== "prepared") {
          const response = await fetch(route, { signal: options.signal, cache: "no-store" });
          receipt = await response.json();
          const taskId = receipt?.data?.taskId || receipt?.taskId;
          if (taskId) update({ taskId, state: "polling", error: "" });
          assertCurrent();
          if (!taskId) {
            throw new Error(receipt.error || (response.status === 404 ? "代理未找到原请求记录，提交结果无法确认；不会重新提交" : "原请求仍在提交或结果待核对，请稍后继续查询；不会创建新任务"));
          }
        }
        if (!job.taskId) {
          assertCurrent();
          update({ state: "submitting", error: "" });
          const response = await fetch(route, {
            method: "POST", headers: { "Content-Type": "application/json" }, signal: options.signal,
            body: JSON.stringify({ ...job.input, revision: job.revision, confirmed: true }),
          });
          receipt = await response.json();
          const taskId = receipt?.data?.taskId || receipt?.data?.task_id || receipt?.taskId;
          // Record the receipt even if cancellation or a project switch happened during its body read.
          if (taskId) update({ taskId, state: "polling", error: "" });
          assertCurrent();
          if (!response.ok || !taskId) throw new Error(receipt.error || "音乐提交尚未返回任务编号，请继续查询原请求");
        }
      }
      const existing = (store.project.files || []).filter(file => file.sunoRequestId === requestId);
      if (job.fileIds?.length && job.fileIds.every(id => existing.some(file => file.id === id))) return job.fileIds.map(id => existing.find(file => file.id === id));
      const result = await pollMusic(route, { ...options, assertCurrent });
      assertCurrent();
      update({ provider: result.provider, state: "downloading", error: "" });
      const entries = makeEntries(result.tracks, job);
      const delivered = entry => (store.project.files || []).find(file => file.sunoRequestId === requestId && file.sunoTrackId === entry.metadata.sunoTrackId);
      const missing = entries.filter(entry => !delivered(entry));
      const before = entries.map(entry => delivered(entry)?.id || null);
      const assertDelivery = () => {
        assertCurrent();
        if (entries.some((entry, index) => (delivered(entry)?.id || null) !== before[index])) throw new Error("原任务的素材清单发生变化，请重新核对后恢复");
      };
      if (missing.length) {
        const prepared = [];
        for (const { index, ...entry } of missing) {
          assertDelivery();
          const audio = await fetch(`${route}/audio/${index}`, { signal: options.signal, cache: "no-store" });
          if (!audio.ok) throw new Error("原任务音频下载失败或链接已过期，不会自动重新生成。");
          prepared.push({ ...entry, blob: await audio.blob() });
        }
        assertDelivery();
        await store.addFilesFromBlobs(prepared, { ...options, assertCurrent: assertDelivery });
      }
      assertCurrent();
      const files = entries.map(delivered);
      if (files.some(file => !file)) throw new Error("音乐素材交付未确认，请核对素材区");
      // Media metadata remains authoritative if the separate journal write hits quota after publication.
      try { update({ state: "completed", fileIds: files.map(file => file.id), tracks: null, error: "" }); }
      catch { store.loadWarnings?.push("歌曲已保存，但任务完成记录写入失败；恢复时会先核对素材，不会重复生成"); }
      return files;
    } catch (error) {
      const message = error?.name === "AbortError" ? "已停止本次查询，原生成任务可能仍在运行" : String(error.message || error).slice(0, 500);
      try { update({ state: "paused", error: message }); } catch { /* Preserve the last durable record. */ }
      if (error && typeof error === "object") error.musicRequestId = requestId;
      throw error;
    }
  }, options.signal);
}

function makeEntries(tracks, job) {
  const names = new Set();
  return tracks.map(item => {
    const title = String(item.title || job.input.title || "生成歌曲"), stem = title.replace(/\.mp3$/i, "");
    let name = `${stem}.mp3`, suffix = 2;
    while (names.has(name.toLowerCase())) name = `${stem} ${suffix++}.mp3`;
    names.add(name.toLowerCase());
    return {
      index: item.index, name, source: "generated",
      metadata: { generationProvider: job.provider || "suno", generationTrackId: String(item.id), generationTaskId: job.taskId, generationRequestId: job.requestId,
        sunoTrackId: String(item.id), sunoTaskId: job.taskId, sunoRequestId: job.requestId, sunoTitle: title,
        sunoLyrics: String(item.prompt || item.lyrics || item.lyric || "").trim(), sunoStyle: String(item.tags || item.style || job.input.style || "").trim() },
    };
  });
}

async function pollMusic(route, { tries = 60, intervalMs = 5000, signal, assertCurrent } = {}) {
  const control = { signal, assertCurrent };
  for (let i = 0; i < tries; i++) {
    checkTask(control);
    const response = await fetch(`${route}/status`, { signal, cache: "no-store" });
    const json = await response.json();
    checkTask(control);
    if (!response.ok) throw new Error(json.error || "音乐任务查询失败");
    if (json.state === "failed") throw new Error("音乐生成失败，请到服务平台核对原任务；不会自动重试。");
    if (json.state === "ready" && Array.isArray(json.tracks) && json.tracks.length) return json;
    await waitForTask(intervalMs, control);
  }
  throw new Error("音乐任务仍在处理；原任务已保留，请稍后继续查询，不需要重新生成。");
}
