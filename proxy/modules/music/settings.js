const fs = require("node:fs");
const { mkdir, writeFile, rename, rm } = require("node:fs/promises");
const { randomUUID, createHash } = require("node:crypto");
const { join } = require("node:path");
const { resolveAddress, invalid } = require("./adapters.js");

const SUNO_API = "https://api.sunoapi.org";
const YINCHAO_API = "https://open.yinchaoyongxian.com";
const MINIMAX_API = "https://api.minimax.io";
const cleanKey = value =>
  typeof value === "string" && value.length <= 4096 && !/[^\x21-\x7e]/.test(value.trim()) ? value.trim() : "";

function createMusicSettings({ directory, legacy }) {
  const target = join(directory, "music-model.json");
  const callbackUrl = legacy.callbackUrl || "https://example.com/suno-callback";
  let saving = false;
  function prepare(value, savedKey, revision = randomUUID()) {
    const address = resolveAddress(value?.baseUrl);
    const model = (typeof value.model === "string" ? value.model.trim() : "") || address.adapter.defaults;
    const apiKey = cleanKey(value.apiKey === "" ? savedKey : value.apiKey);
    if (!apiKey || !/^[A-Za-z0-9_.+-]{1,100}$/.test(model) || (address.adapter.models && !address.adapter.models.includes(model))) {
      throw invalid("请填写有效的 API Key 和该接口支持的模型名。");
    }
    const binding = createHash("sha256").update(JSON.stringify([address.baseUrl, apiKey])).digest("hex");
    return { ...address, model, apiKey, revision, binding, callbackUrl };
  }
  let active, custom = false;
  try {
    const saved = JSON.parse(fs.readFileSync(target, "utf8"));
    active = prepare(saved, "", saved.revision || randomUUID());
    custom = true;
  } catch (error) {
    if (error.code !== "ENOENT") {
      // A broken explicit profile must not silently route a paid request elsewhere.
      console.warn("音乐模型配置无法读取，请在设置中重新保存。");
      return settingsApi();
    }
    const old = [["yinchao", YINCHAO_API], ["minimax", MINIMAX_API]].flatMap(([provider, baseUrl]) => {
      try {
        const file = join(directory, `music-${provider}.json`);
        return [{ profile: prepare({ ...JSON.parse(fs.readFileSync(file, "utf8")), baseUrl }), modified: fs.statSync(file).mtimeMs }];
      } catch { return []; }
    }).sort((a, b) => b.modified - a.modified);
    // The prior release never activated its UI-only profiles. Keep the original environment service first.
    const fallback = legacy.sunoKey ? { baseUrl: SUNO_API, apiKey: legacy.sunoKey, model: legacy.sunoModel }
      : legacy.yinchaoKey ? { baseUrl: YINCHAO_API, apiKey: legacy.yinchaoKey } : null;
    if (fallback) {
      try { active = prepare(fallback); } catch { console.warn("既有音乐模型配置无法读取，请在设置中重新保存。"); }
    } else if (old.length) {
      active = old[0].profile;
      custom = true;
    }
  }
  return settingsApi();

  function settingsApi() {
    const status = () => ({
      configured: Boolean(active), baseUrl: custom ? active.baseUrl : "", model: custom ? active.model : "",
      revision: active?.revision || "",
    });
    return {
      status, current: () => active,
      async save(value) {
        const address = resolveAddress(value?.baseUrl);
        const next = prepare(value, active?.baseUrl === address.baseUrl ? active.apiKey : "");
        if (saving) throw Object.assign(new Error("音乐设置正在保存，请稍后重试。"), { status: 409 });
        saving = true;
        const temporary = join(directory, `music-model-${randomUUID()}.tmp`);
        try {
          await mkdir(directory, { recursive: true, mode: 0o700 });
          await writeFile(temporary, JSON.stringify({ baseUrl: next.baseUrl, model: next.model, apiKey: next.apiKey, revision: next.revision }), { flag: "wx", mode: 0o600 });
          await rename(temporary, target);
          active = next;
          custom = true;
          return status();
        } finally {
          saving = false;
          await rm(temporary, { force: true }).catch(() => {});
        }
      },
    };
  }
}

module.exports = { createMusicSettings };
