import { setMusicRevision } from "../generation/provider.js";

const WELCOME_KEY = "chatdaw-model-welcome-v1";

export function initModelSettings({ onSaved } = {}) {
  const dialog = document.getElementById("model-settings");
  const welcome = document.getElementById("model-welcome");
  const form = document.getElementById("text-model-form");
  const save = form.querySelector("button[type=submit]");
  const feedback = form.querySelector("[data-model-feedback]");
  const textStatus = form.querySelector("[data-text-status]");
  const musicStatus = dialog.querySelector("[data-music-status]");
  const musicForm = document.getElementById("music-model-form");
  const musicSave = musicForm.querySelector("button[type=submit]");
  const musicFeedback = musicForm.querySelector("[data-model-feedback]");
  let musicSaving = false;
  let request, config, seen = false;
  const rememberWelcome = () => {
    seen = true;
    try { localStorage.setItem(WELCOME_KEY, "1"); } catch {}
  };
  function select(tab) {
    for (const button of dialog.querySelectorAll("[data-model-tab]")) {
      button.setAttribute("aria-pressed", String(button.dataset.modelTab === tab));
    }
    form.hidden = tab !== "text";
    musicForm.hidden = tab !== "music";
  }
  function renderText(text) {
    textStatus.textContent = text.configured ? "已配置（未验证）" : "未配置";
    form.elements.baseUrl.value = text.baseUrl || "";
    form.elements.model.value = text.model || "";
    form.elements.apiKey.value = "";
    form.elements.apiKey.placeholder = text.configured ? "留空保留当前 Key" : "";
    form.elements.apiKey.required = !text.configured;
  }
  function renderMusic(state) {
    setMusicRevision(state.revision);
    const { baseUrl, model, apiKey } = musicForm.elements;
    baseUrl.value = state.baseUrl || "";
    model.value = state.model || "";
    apiKey.value = "";
    apiKey.placeholder = state.baseUrl ? "同一地址留空保留当前 Key" : "";
    musicStatus.textContent = state.configured
      ? state.baseUrl ? "已配置（未验证）" : "正在使用已有的本机配置（未验证）"
      : "未配置";
  }
  async function refresh() {
    if (request) return request;
    request = (async () => {
      save.disabled = true;
      musicSave.disabled = true;
      try {
        const response = await fetch("/api/model-settings", { cache: "no-store", signal: AbortSignal.timeout(5000) });
        if (!response.ok) throw new Error();
        config = await response.json();
        renderText(config.text);
        if (!musicSaving) renderMusic(config.music);
        musicSave.disabled = musicSaving;
        save.disabled = false;
        return config;
      } catch {
        config = null;
        if (!musicSaving) setMusicRevision("");
        textStatus.textContent = musicStatus.textContent = "本地服务未连接";
      }
    })().finally(() => { request = null; });
    return request;
  }
  function open(tab = "text") {
    if (welcome.open) welcome.close();
    rememberWelcome();
    select(tab);
    if (!dialog.open) {
      feedback.textContent = "";
      musicFeedback.textContent = "";
      dialog.showModal();
      void refresh();
    }
  }
  document.getElementById("btn-text-model-settings").addEventListener("click", () => open("text"));
  document.getElementById("btn-music-model-settings").addEventListener("click", () => open("music"));
  dialog.querySelector("[data-model-close]").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => {
    form.elements.apiKey.value = "";
    musicForm.elements.apiKey.value = "";
  });
  for (const button of dialog.querySelectorAll("[data-model-tab]")) {
    button.addEventListener("click", () => select(button.dataset.modelTab));
  }
  welcome.querySelector("[data-model-skip]").addEventListener("click", () => welcome.close());
  welcome.querySelector("[data-model-setup]").addEventListener("click", () => open());
  welcome.addEventListener("close", rememberWelcome);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (save.disabled || !config) return;
    save.disabled = true;
    feedback.textContent = "正在保存…";
    try {
      const response = await fetch("/api/model-settings/text", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(Object.fromEntries(new FormData(form))),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "保存失败");
      config.text = data;
      renderText(data);
      feedback.textContent = "已保存，可以在助手中发一条消息验证。";
      onSaved?.();
    } catch (error) {
      feedback.textContent = error.message || "保存失败";
    } finally { save.disabled = false; }
  });
    musicForm.addEventListener("submit", async event => {
      event.preventDefault();
      if (musicSave.disabled || !config) return;
      musicSave.disabled = musicSaving = true;
      musicFeedback.textContent = "正在保存…";
      try {
        const response = await fetch("/api/model-settings/music", {
          method: "PUT", headers: { "Content-Type": "application/json" },
          body: JSON.stringify(Object.fromEntries(new FormData(musicForm))),
          signal: AbortSignal.timeout(5000),
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "保存失败");
        if (config) config.music = data;
        renderMusic(data);
        musicFeedback.textContent = "已保存。生成任务仍需在助手里确认。";
        onSaved?.();
      } catch (error) {
        musicFeedback.textContent = error.name === "TimeoutError" ? "保存超时，请重新打开设置查看状态。" : error.message || "保存失败";
      } finally { musicSaving = false; musicSave.disabled = !config; }
    });
  void refresh().then(state => {
    let previouslySeen = false;
    try { previouslySeen = localStorage.getItem(WELCOME_KEY) === "1"; } catch {}
    if (state && !state.text.configured && !state.music.configured && !dialog.open && !seen && !previouslySeen) {
      rememberWelcome();
      welcome.showModal();
    }
  });
  return { open };
}
