const invalid = message => Object.assign(new Error(message), { status: 400 });
const text = value => typeof value === "string" ? value.trim() : "";

const adapters = {
  yinchao: {
    origins: ["https://open.yinchaoyongxian.com"], paths: ["/", "/api/v1", "/api/v1/song/generate"],
    defaults: "v4.5", models: ["v4.5", "v3.5"],
    prepare(input, config) {
      if (input.instrumental) throw invalid("当前配置只支持普通生歌，不支持纯音乐。");
      const prompt = [input.title, input.style, input.prompt].filter(Boolean).join("，") || "根据歌词创作歌曲";
      const older = config.model === "v3.5";
      if (prompt.length > (older ? 1000 : 3000) || input.lyrics.length > (older ? 3000 : 5000)) throw invalid("创作要求或歌词超过当前模型限制。");
      return { model: config.model, task_type: "normal", prompt, n: 2, ...(input.lyrics ? { lyric: input.lyrics } : {}) };
    },
    async submit({ json, body }) {
      const data = await json("/api/v1/song/generate", body);
      return { taskId: text(data?.id) };
    },
    async status({ json, taskId }) {
      const data = await json("/api/v1/task/query?" + new URLSearchParams({ task_id: taskId }));
      const choices = data?.choices;
      if (choices?.some?.(track => track.status === "fail")) return { failed: true };
      return { tracks: Array.isArray(choices) && choices.length === 2 && choices.every(track => track.status === "done") && choices };
    },
  },
  suno: {
    origins: ["https://api.sunoapi.org", "https://apibox.erweima.ai"], paths: ["/", "/api/v1", "/api/v1/generate"],
    defaults: "V6",
    prepare(input, config) {
      const customMode = Boolean(input.lyrics) || input.customMode === true;
      const prompt = customMode ? (input.instrumental ? "" : input.lyrics || input.prompt) : input.prompt || input.lyrics;
      if (!customMode && prompt.length > 500) throw invalid("创作要求过长，请缩短到 500 字符以内。");
      return { model: config.model, customMode, instrumental: input.instrumental, prompt, callBackUrl: config.callbackUrl,
        ...(customMode ? { style: input.style || "华语流行", title: (input.title || "ChatDaw 作品").slice(0, 80) } : {}) };
    },
    async submit({ json, body }) {
      const data = await json("/api/v1/generate", body);
      if ([401, 402, 403].includes(Number(data?.code))) throw Object.assign(new Error("authorization rejected"), { authorizationRejected: true });
      if (Number(data?.code) !== 200) return {};
      return { taskId: text(data?.data?.taskId || data?.data?.task_id) };
    },
    async status({ json, taskId }) {
      const result = await json("/api/v1/generate/record-info?" + new URLSearchParams({ taskId }));
      if (Number(result?.code) !== 200 || !result?.data) throw new Error("invalid query");
      const data = result.data, status = text(data.status).toUpperCase(), tracks = data.response?.sunoData;
      if (status.includes("FAIL") || /CALLBACK_EXCEPTION|SENSITIVE_WORD_ERROR/.test(status) || data.errorMessage) return { failed: true };
      return { tracks: status === "SUCCESS" && Array.isArray(tracks) && tracks.length >= 2 && tracks };
    },
  },
  minimax: {
    origins: ["https://api.minimax.io", "https://api.minimaxi.com"], paths: ["/", "/v1", "/v1/music_generation"],
    defaults: "music-3.0", models: ["music-3.0", "music-2.6"], timeoutMs: 300000,
    prepare(input, config) {
      const prompt = [input.title, input.style, input.prompt].filter(Boolean).join("，");
      if (prompt.length > 2000 || input.lyrics.length > 3500 || (!prompt && input.instrumental)) throw invalid("请检查创作要求和歌词是否符合当前模型限制。");
      return { model: config.model, ...(prompt ? { prompt } : {}), ...(input.instrumental
        ? { is_instrumental: true } : input.lyrics ? { lyrics: input.lyrics } : { lyrics_optimizer: true }),
      stream: false, output_format: "url", audio_setting: { format: "mp3" } };
    },
    async submit({ json, body, requestId, input }) {
      const result = await json("/v1/music_generation", body);
      if (result?.base_resp?.status_code !== 0 || result?.data?.status !== 2 || !text(result.data.audio)) return {};
      return { taskId: requestId,
        tracks: [{ id: requestId, title: input.title, lyric: input.instrumental ? "" : input.lyrics, audio_url: result.data.audio }] };
    },
  },
};

function resolveAddress(value) {
  let url;
  try {
    if (text(value).length > 300) throw new Error("address too long");
    url = new URL(text(value));
  } catch { throw invalid("请输入已适配服务的 HTTPS API 地址。"); }
  if (url.username || url.password || url.search || url.hash) throw invalid("API 地址不能包含凭据、参数或片段。");
  const pathname = url.pathname.replace(/\/+$/, "") || "/";
  for (const [provider, adapter] of Object.entries(adapters)) {
    if (adapter.origins.includes(url.origin) && adapter.paths.includes(pathname)) return { provider, baseUrl: url.origin, adapter };
  }
  throw invalid("暂不支持此音乐 API 地址，请查看支持的接口。");
}

function adapterClient(config, fetchImpl) {
  return async (pathname, body) => {
    const response = await fetchImpl(new URL(pathname, config.baseUrl), {
      signal: AbortSignal.timeout(config.adapter.timeoutMs || 60000), redirect: "error",
      headers: { Authorization: `Bearer ${config.apiKey}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) {
      await response.body?.cancel?.();
      throw Object.assign(new Error("upstream rejected"), { authorizationRejected: [401, 402, 403].includes(response.status) });
    }
    return response.json();
  };
}

module.exports = { resolveAddress, adapterClient, invalid };
