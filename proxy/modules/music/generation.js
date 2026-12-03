const fs = require("node:fs/promises");
const { join } = require("node:path");
const { createHash } = require("node:crypto");
const { validId, saveReceipt, readReceipt, sendReceipt } = require("./receipts.js");
const { adapterClient } = require("./adapters.js");
const { downloadAudio, httpsAudioUrl } = require("./audio-download.js");

const uncertain = "音乐任务提交结果尚未确认；不会自动重发，请先核对原任务。";
const field = value => typeof value === "string" ? value.trim() : "";
function normalizeTracks(tracks) {
  if (!Array.isArray(tracks) || tracks.length < 1 || tracks.length > 8) throw new Error("invalid track count");
  const result = tracks.map(track => {
    const id = field(track.id).slice(0, 200);
    if (!id) throw new Error("missing track ID");
    const url = httpsAudioUrl(track.audio_url || track.audioUrl || track.source_audio_url).href;
    return { id, url, title: field(track.title).slice(0, 200), lyric: field(track.prompt || track.lyrics || track.lyric).slice(0, 10000),
      style: field(track.tags || track.style).slice(0, 1000) };
  });
  if (new Set(result.map(track => track.id)).size !== result.length) throw new Error("duplicate track");
  return result;
}

function registerMusicGeneration(app, { settings, requestDirectory, fetchImpl = globalThis.fetch, fetchAudio = downloadAudio }) {
  const pending = new Map();
  const submitting = new Set();
  const route = "/api/music/jobs";
  const safe = handler => async (req, res) => {
    res.set("Cache-Control", "no-store");
    const { requestId } = req.params;
    if (!validId(requestId)) return res.status(400).json({ error: "请求编号无效。" });
    try { return await handler(req, res, join(requestDirectory, requestId), requestId); }
    catch (error) { return res.status(error.status || 502).json({ error: error.status ? error.message : "音乐任务暂时无法处理；不会重新提交。" }); }
  };
  app.post(route + "/:requestId", safe(async (req, res, directory, requestId) => {
    if (!req.is("application/json")) return res.status(415).json({ error: "需要 JSON 请求。" });
    const { revision, confirmed, ...raw } = req.body || {};
    const input = { prompt: field(raw.prompt), lyrics: field(raw.lyrics), style: field(raw.style), title: field(raw.title),
      instrumental: raw.instrumental === true, customMode: raw.customMode === true };
    if ((!input.prompt && !input.lyrics) || input.prompt.length > 4000 || input.lyrics.length > 5000 || input.style.length > 1000 || input.title.length > 200) {
      return res.status(400).json({ error: "请检查创作要求、标题和歌词长度。" });
    }
    const fingerprint = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    const sendExisting = receipt => receipt.fingerprint && receipt.fingerprint !== fingerprint
      ? res.status(409).json({ error: "同一请求编号不能用于不同的歌曲要求。" })
      : sendReceipt(res, requestId, receipt);
    const existing = await readReceipt(directory);
    if (existing) return sendExisting(existing);
    const config = settings.current();
    if (!config) return res.status(503).json({ error: "请先在「音乐模型」里保存 API 地址和 Key。", code: "MUSIC_NOT_CONFIGURED" });
    if (confirmed !== true || revision !== config.revision) return res.status(409).json({ error: "音乐模型配置已变更或未确认，请重新确认生成。" });
    const body = config.adapter.prepare(input, config);
    await fs.mkdir(requestDirectory, { recursive: true, mode: 0o700 });
    try { await fs.mkdir(directory, { mode: 0o700 }); }
    catch (error) {
      if (error.code !== "EEXIST") throw error;
      return sendExisting(await readReceipt(directory) || { state: "unknown" });
    }
    let receipt = { requestId, fingerprint, binding: config.binding, provider: config.provider, state: "submitting" };
    submitting.add(requestId);
    try {
      await saveReceipt(directory, receipt);
      const parent = await fs.open(requestDirectory, "r");
      try { await parent.sync(); } finally { await parent.close(); }
      if (settings.current()?.revision !== config.revision) {
        receipt = { ...receipt, state: "unknown", error: "配置已变更，原请求未提交，请重新确认生成。" };
        await saveReceipt(directory, receipt);
        return sendReceipt(res, requestId, receipt);
      }
      const result = await config.adapter.submit({ json: adapterClient(config, fetchImpl), body, requestId, input });
      if (!result.taskId) throw new Error("no task ID");
      const next = { ...receipt, state: "accepted", taskId: result.taskId, ...(result.tracks ? { tracks: normalizeTracks(result.tracks) } : {}) };
      await saveReceipt(directory, next);
      receipt = next;
    } catch (error) {
      receipt = error.authorizationRejected
        ? { ...receipt, state: "rejected", error: "音乐服务拒绝了请求，请核对 API Key、模型权限或账户额度；不会自动重发。" }
        : { ...receipt, state: "unknown", error: uncertain };
      await saveReceipt(directory, receipt);
    } finally { submitting.delete(requestId); }
    return sendReceipt(res, requestId, receipt);
  }));
  app.get(route + "/:requestId", safe(async (_req, res, directory, requestId) => {
    const receipt = await readReceipt(directory);
    if (!receipt) return res.status(404).json({ error: "本机没有原请求记录；不会自动重发。", submissionState: "not-found" });
    if (receipt.state === "submitting" && !submitting.has(requestId)) return sendReceipt(res, requestId, { state: "unknown", error: uncertain });
    return sendReceipt(res, requestId, receipt);
  }));
  app.get(route + "/:requestId/status", safe(async (_req, res, directory, requestId) => {
    let receipt = await readReceipt(directory);
    if (receipt?.state !== "accepted") return res.status(409).json({ error: uncertain });
    if (!receipt.tracks) {
      const config = settings.current();
      if (config?.binding !== receipt.binding) return res.status(409).json({ error: "请恢复提交原任务时使用的音乐服务地址和 Key，再继续查询。" });
      if (!config.adapter.status) return res.status(409).json({ error: uncertain });
      let query = pending.get(requestId);
      if (!query) {
        query = (async () => {
          const result = await config.adapter.status({ json: adapterClient(config, fetchImpl), taskId: receipt.taskId });
          if (result.failed) return { failed: true };
          if (!result.tracks) return {};
          const tracks = normalizeTracks(result.tracks);
          await saveReceipt(directory, { ...receipt, tracks });
          return { tracks };
        })().finally(() => pending.delete(requestId));
        pending.set(requestId, query);
      }
      const result = await query;
      if (result.failed) return res.json({ state: "failed" });
      if (!result.tracks) return res.json({ state: "pending" });
      receipt = { ...receipt, tracks: result.tracks };
    }
    return res.json({ state: "ready", provider: receipt.provider, tracks: receipt.tracks.map(({ url, ...track }, index) => ({ ...track, index })) });
  }));
  app.get(route + "/:requestId/audio/:index", safe(async (req, res, directory) => {
    const receipt = await readReceipt(directory);
    const track = /^\d$/.test(req.params.index) && receipt?.state === "accepted" && receipt.tracks?.[Number(req.params.index)];
    if (!track) return res.status(404).json({ error: "没有这个任务的音频结果。" });
    try {
      const body = await fetchAudio(track.url);
      return res.type("audio/mpeg").set("X-Content-Type-Options", "nosniff").send(body);
    } catch {
      return res.status(502).json({ error: "原任务音频下载失败或链接已过期，不会重新生成。" });
    }
  }));
}

module.exports = { registerMusicGeneration };
