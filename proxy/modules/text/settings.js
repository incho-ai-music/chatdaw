const { readFileSync } = require("node:fs");
const { mkdir, writeFile, rename, rm } = require("node:fs/promises");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const { createTextClient } = require("./client.js");

function createTextSettings({ directory, initial, normalizeBase, timeoutMs }) {
  const target = path.join(directory, "text-model.json");
  const badInput = message => Object.assign(new Error(message), { status: 400 });
  function parse(value, current = {}) {
    const clean = (value, limit) => typeof value === "string" && value.length <= limit && !/[\x00-\x1f\x7f]/.test(value) ? value.trim() : "";
    const baseUrl = normalizeBase(clean(value?.baseUrl, 2048));
    const model = clean(value?.model, 200);
    const supplied = value?.apiKey !== undefined && value.apiKey !== "";
    const apiKey = supplied ? clean(value.apiKey, 4096) : baseUrl === current.baseUrl ? current.apiKey : "";
    if (!baseUrl || !model || !apiKey) throw badInput("请填写有效的服务地址、模型和 API Key；更换地址时须重新填写 Key。");
    const url = new URL(baseUrl);
    if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
      throw badInput("非本机服务地址须使用 HTTPS。");
    }
    return { baseUrl, model, apiKey };
  }
  let settings = initial;
  try { settings = parse(JSON.parse(readFileSync(target, "utf8"))); }
  catch (error) { if (error.code !== "ENOENT") console.warn("无法读取已保存的文本设置，使用环境配置。"); }

  const build = ({ baseUrl, model, apiKey }) => createTextClient({
    provider: { id: "文本助手", endpoint: baseUrl ? `${baseUrl}/chat/completions` : "", model }, apiKey, timeoutMs,
  });
  let client = build(settings);
  let pending = false;
  const status = () => ({ baseUrl: settings.baseUrl, model: settings.model, configured: client.configured });
  async function save(value) {
    if (pending) throw Object.assign(new Error("正在保存配置，请稍后重试。"), { status: 409 });
    const next = parse(value, settings);
    const temporary = path.join(directory, `text-${randomUUID()}.tmp`);
    pending = true;
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writeFile(temporary, JSON.stringify(next), { flag: "wx", mode: 0o600 });
      await rename(temporary, target);
      settings = next;
      client = build(settings);
      return status();
    } finally {
      pending = false;
      await rm(temporary, { force: true }).catch(() => {});
    }
  }
  return {
    status, save,
    client: { get configured() { return client.configured; }, complete: (...args) => client.complete(...args) },
  };
}
module.exports = { createTextSettings };
