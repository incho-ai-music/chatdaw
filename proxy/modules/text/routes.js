const { randomUUID } = require("node:crypto");
const { DAW_TOOLS, SYSTEM_PROMPT } = require("./contract.js");

function registerChatRoute(app, { client, extraTools = [], extraSystemPrompt = "" }) {
  app.post("/api/chat", async (req, res) => {
    const requestId = randomUUID();
    res.set("X-Request-ID", requestId);
    if (!client.configured) return res.status(503).json({
      error: "请先在模型设置中配置文本助手。", code: "TEXT_NOT_CONFIGURED",
    });
    const { messages = [], projectState = null } = req.body || {};
    if (!Array.isArray(messages) || !messages.length || messages.length > 200 || messages.some(message =>
      !message || typeof message !== "object" || !["user", "assistant", "tool", "system"].includes(message.role)
    )) return res.status(400).json({ error: "messages 需要包含 1–200 条有效对话消息", code: "INVALID_MESSAGES" });
    if (projectState !== null && (typeof projectState !== "object" || Array.isArray(projectState))) {
      return res.status(400).json({ error: "projectState 必须是工程摘要对象", code: "INVALID_PROJECT_STATE" });
    }
    const enriched = messages.map((message, index) => {
      if (index !== messages.length - 1 || message.role !== "user" || !projectState) return message;
      return { ...message, content: `${message.content}\n\n[当前工程状态]\n${JSON.stringify(projectState)}` };
    });
    const controller = new AbortController();
    const cancel = () => { if (!res.writableEnded) controller.abort(); };
    req.once("aborted", cancel);
    res.once("close", cancel);
    try {
      const upstream = await client.complete({
        messages: [{ role: "system", content: SYSTEM_PROMPT }, ...(extraSystemPrompt ? [{ role: "system", content: extraSystemPrompt }] : []), ...enriched],
        tools: [...DAW_TOOLS, ...extraTools],
        tool_choice: "auto",
        stream: false,
      }, { signal: controller.signal });
      const data = await upstream.json();
      if (res.destroyed) return;
      if (!upstream.ok) return res.status(upstream.status).json({
        error: data?.error?.message || JSON.stringify(data), code: "TEXT_UPSTREAM_ERROR",
        retryable: upstream.status === 429 || upstream.status >= 500, requestId,
      });
      res.json(data);
    } catch (error) {
      if (!res.destroyed) res.status(error.status || 502).json({
        error: error.message || "文本请求失败", code: error.code || "TEXT_SERVICE_ERROR", retryable: Boolean(error.retryable), requestId,
      });
    } finally {
      req.removeListener("aborted", cancel);
      res.removeListener("close", cancel);
    }
  });
}

module.exports = { registerChatRoute };
