const PREFIX = "chatdaw-music-job-v1:";
const listeners = new Set();

export function readMusicJobs(storage = globalThis.localStorage) {
  if (!storage) throw new Error("本地任务存储不可用，未提交音乐生成任务");
  const jobs = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (!key?.startsWith(PREFIX)) continue;
    let job;
    try { job = JSON.parse(storage.getItem(key)); } catch { throw new Error("本地音乐任务记录损坏，请先备份并检查；未创建新任务"); }
    if (![1, 2].includes(job?.version) || (job.version === 2 && typeof job.revision !== "string")
      || key !== PREFIX + job.requestId || typeof job.projectId !== "string" || !job.input || typeof job.input !== "object") {
      throw new Error("本地音乐任务记录无效，未创建新任务");
    }
    jobs.push(job);
  }
  return jobs.sort((a, b) => b.createdAt - a.createdAt);
}

export function writeMusicJob(job, storage = globalThis.localStorage) {
  if (!storage) throw new Error("本地任务存储不可用，未提交音乐生成任务");
  storage.setItem(PREFIX + job.requestId, JSON.stringify({ ...job, updatedAt: Date.now() }));
  for (const listener of listeners) {
    try { listener(); } catch { /* A view failure must not invalidate a durable receipt. */ }
  }
}

export function subscribeMusicJobs(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
