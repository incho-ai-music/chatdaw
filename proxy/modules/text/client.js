class TextServiceError extends Error {
  constructor(message, { status = 502, code = "TEXT_SERVICE_ERROR", retryable = false } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

function createTextClient({ provider, apiKey = "", timeoutMs = 90000, fetchImpl = globalThis.fetch }) {
  const timeout = Math.max(1, Math.min(180000, Number(timeoutMs) || 90000));
  let endpointValid = false;
  try {
    const url = new URL(provider.endpoint);
    endpointValid = ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
  } catch {}
  const configured = Boolean(apiKey.trim() && provider.model?.trim() && endpointValid);
  const redact = text => apiKey ? String(text).split(apiKey).join("[已隐藏]") : String(text);

  async function complete(body, { signal } = {}) {
    if (!configured) throw new TextServiceError("请配置文本服务地址、模型和 Key", { status: 503, code: "TEXT_NOT_CONFIGURED" });
    if (signal?.aborted) throw new TextServiceError("文本请求已取消", { status: 499, code: "TEXT_CANCELLED" });
    const controller = new AbortController();
    let timedOut = false;
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeout);
    const interrupted = new Promise((_, reject) => {
      controller.signal.addEventListener("abort", () => reject(new TextServiceError(
        timedOut ? "文本服务响应超时，请稍后重试" : "文本请求已取消",
        { status: timedOut ? 504 : 499, code: timedOut ? "TEXT_TIMEOUT" : "TEXT_CANCELLED", retryable: timedOut }
      )), { once: true });
    });
    try {
      // The deadline covers both response headers and body consumption. Never retry a paid request implicitly.
      const request = (async () => {
        const requestBody = { ...body, model: provider.model };
        // The current gateway requires reasoning disabled for this model's Chat Completions function tools.
        if (provider.model === "gpt-6-luna" && body.tools?.some(tool => tool.type === "function") && body.reasoning_effort === undefined) {
          requestBody.reasoning_effort = "none";
        }
        const response = await fetchImpl(provider.endpoint, {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify(requestBody),
          signal: controller.signal,
        });
        const text = await response.text();
        let data;
        try { data = JSON.parse(response.ok ? text : redact(text)); }
        catch {
          if (response.ok) throw new TextServiceError("文本服务返回了无效的 JSON 响应", { code: "TEXT_INVALID_RESPONSE" });
          data = { error: { message: "文本服务返回了非 JSON 错误响应" } };
        }
        return { ok: response.ok, status: response.status, async json() { return data; } };
      })();
      return await Promise.race([request, interrupted]);
    } catch (error) {
      if (controller.signal.aborted) {
        throw new TextServiceError(timedOut ? "文本服务响应超时，请稍后重试" : "文本请求已取消", {
          status: timedOut ? 504 : 499, code: timedOut ? "TEXT_TIMEOUT" : "TEXT_CANCELLED", retryable: timedOut,
        });
      }
      if (error instanceof TextServiceError) throw error;
      throw new TextServiceError("无法连接文本服务，请检查网络或服务配置", { code: "TEXT_NETWORK_ERROR", retryable: true });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }

  return Object.freeze({ configured, complete });
}

module.exports = { createTextClient, TextServiceError };
