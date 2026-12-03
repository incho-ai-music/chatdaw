import { prepareHummingInput } from "../editing/humming.js";
import { ExternalAudioCapture } from "../audio/external-capture.js";
import { escapeHtml } from "./dom.js";
import { notifyInfo, notifySuccess } from "./notify.js";

const mounted = new WeakMap();
const pitchName = pitch => `${["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"][pitch % 12]}${Math.floor(pitch / 12) - 1}`;

export function initHummingInput(store, engine) {
  const button = document.getElementById("btn-humming-input");
  if (!button) return;
  mounted.get(button)?.();
  const dialog = document.createElement("dialog"); dialog.className = "humming-input";
  dialog.setAttribute("aria-labelledby", "humming-input-title");
  dialog.innerHTML = `<header><div><h2 id="humming-input-title">哼唱转 MIDI</h2><p>单声部 · 本地识别 · 最长 60 秒</p></div><button type="button" data-hum-close aria-label="关闭哼唱窗口" title="关闭">×</button></header>
    <div class="humming-source-controls"><button type="button" data-hum-record>开始录音</button><button type="button" data-hum-import>导入音频</button>
    <select data-hum-source aria-label="已有音频素材"></select><input data-hum-file type="file" accept="audio/*,.wav,.mp3,.m4a,.webm,.ogg,.flac" hidden></div>
    <p class="humming-source-name" data-hum-name>未选择音频</p><audio data-hum-audio controls hidden></audio>
    <div class="humming-options"><label>起始拍<input data-hum-start type="number" min="0" max="1000000" step="0.25" value="0"></label><span data-hum-tempo></span><button type="button" data-hum-analyze>识别旋律</button></div>
    <progress data-hum-progress max="1" value="0" aria-label="旋律识别进度" hidden></progress><p data-hum-status role="status" aria-live="polite">未开始</p>
    <div data-hum-result hidden><div class="humming-result-head"><strong data-hum-count></strong><span data-hum-range></span></div><div class="humming-note-preview"><table><thead><tr><th>音高</th><th>起点 / 秒</th><th>时值 / 秒</th></tr></thead><tbody data-hum-notes></tbody></table></div></div>
    <footer><button type="button" data-hum-cancel>取消</button><button type="button" class="primary" data-hum-publish>新建 MIDI 轨</button></footer>`;
  document.body.appendChild(dialog);
  const el = key => dialog.querySelector(`[data-hum-${key}]`);
  const lifetime = new AbortController();
  let phase = "idle", controller = null, capture = null, timer = null, source = null, ownedUrl = null;
  let session = null, serial = 0, openedProject = null;
  const listen = (target, name, handler) => target.addEventListener(name, handler, { signal: lifetime.signal });
  function renderControls() {
    const busy = phase !== "idle";
    el("record").textContent = phase === "recording" ? "停止录音" : phase === "permission" ? "取消授权等待" : "开始录音";
    el("record").disabled = ["analyzing", "publishing"].includes(phase);
    el("import").disabled = el("source").disabled = busy;
    el("analyze").disabled = busy || !source;
    el("publish").disabled = busy || !session;
    el("start").disabled = phase === "publishing";
    el("close").disabled = el("cancel").disabled = phase === "publishing";
    el("progress").hidden = phase !== "analyzing";
  }
  function cancelTask() {
    serial++; controller?.abort(); controller = null;
    capture?.stop(); capture?.cleanup(); capture = null;
    clearInterval(timer); timer = null; phase = "idle";
  }
  function clearSource() {
    el("audio").pause(); el("audio").removeAttribute("src"); el("audio").load(); el("audio").hidden = true;
    if (ownedUrl) URL.revokeObjectURL(ownedUrl); ownedUrl = null; source = null; session = null;
    el("result").hidden = true; el("name").textContent = "未选择音频";
  }
  function loadSource(next) {
    cancelTask(); clearSource(); source = next;
    const url = next.blob ? (ownedUrl = URL.createObjectURL(next.blob)) : next.url;
    el("audio").src = url; el("audio").hidden = false; el("name").textContent = next.name;
    el("status").textContent = "待识别"; renderControls();
  }
  function close() { cancelTask(); clearSource(); dialog.close(); renderControls(); }
  function showError(error) {
    if (error.name !== "AbortError") el("status").textContent = error.name === "NotAllowedError" ? "麦克风未授权，可使用导入音频" : error.message;
  }
  listen(button, "click", () => {
    cancelTask(); clearSource(); openedProject = store.project;
    el("source").innerHTML = `<option value="">已有音频素材</option>${store.project.files.map(file => `<option value="${escapeHtml(file.id)}">${escapeHtml(file.name)}</option>`).join("")}`;
    el("start").value = String(Math.max(0, engine.getPlayheadBeat()));
    el("tempo").textContent = `${store.project.bpm} BPM`; el("status").textContent = "未开始";
    engine.pause(); renderControls(); dialog.showModal();
  });
  listen(dialog, "keydown", event => event.stopPropagation());
  listen(dialog, "cancel", event => { event.preventDefault(); if (phase !== "publishing") close(); });
  listen(el("close"), "click", close); listen(el("cancel"), "click", close);
  listen(el("import"), "click", () => { el("file").value = ""; el("file").click(); });
  listen(el("file"), "change", () => {
    if (phase !== "idle") return;
    const file = el("file").files?.[0];
    if (file) loadSource({ blob: file, name: file.name });
  });
  listen(el("source"), "change", () => {
    if (phase !== "idle") return;
    const file = store.getFile(el("source").value);
    if (file?.objectUrl) loadSource({ fileId: file.id, name: file.name, url: file.objectUrl });
  });
  listen(el("record"), "click", async () => {
    if (phase === "recording") { capture?.stop(); return; }
    if (phase === "permission") { cancelTask(); el("status").textContent = "已取消"; renderControls(); return; }
    if (phase !== "idle") return;
    cancelTask(); clearSource(); engine.pause();
    const token = serial, abort = new AbortController(); controller = abort;
    phase = "permission"; el("status").textContent = "等待麦克风授权"; renderControls();
    const localCapture = new ExternalAudioCapture({ mediaDevices: {
      async getUserMedia(constraints) {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error("当前浏览器不支持录音，请导入音频");
        const stream = await navigator.mediaDevices.getUserMedia({ ...constraints, audio: { ...constraints.audio, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
        if (abort.signal.aborted || store.project !== openedProject) { for (const track of stream.getTracks()) track.stop(); throw new DOMException("录音已取消", "AbortError"); }
        return stream;
      },
    } });
    capture = localCapture;
    try {
      const input = store.project.audioInput?.provider === "native-audio-return" ? {} : structuredClone(store.project.audioInput);
      const recording = await localCapture.record({ durationMs: 59500, audioInput: { ...input, channelCount: 1 }, monitor: false,
        onStarted: () => {
          if (abort.signal.aborted) { localCapture.stop(); return; }
          phase = "recording"; const started = Date.now();
          timer = setInterval(() => { el("status").textContent = `录音中 · ${Math.floor((Date.now() - started) / 1000)} 秒`; }, 200);
          el("status").textContent = "录音中 · 0 秒"; renderControls();
        } });
      if (token !== serial || abort.signal.aborted) return;
      const extension = recording.blob.type.includes("wav") ? "wav" : recording.blob.type.includes("ogg") ? "ogg" : recording.blob.type.includes("mp4") ? "m4a" : "webm";
      const stamp = new Date().toLocaleString("sv-SE", { timeZone: "Asia/Shanghai" }).replace(/[: ]/g, "-");
      loadSource({ blob: recording.blob, name: `哼唱录音-${stamp}.${extension}` });
    } catch (error) { if (token === serial) showError(error); }
    finally { localCapture.cleanup(); if (capture === localCapture) { capture = null; clearInterval(timer); timer = null; phase = "idle"; renderControls(); } }
  });
  listen(el("analyze"), "click", async () => {
    if (phase !== "idle" || !source) return;
    cancelTask(); session = null; el("result").hidden = true;
    const token = serial, abort = new AbortController(); controller = abort;
    phase = "analyzing"; el("status").textContent = "正在识别旋律"; renderControls();
    try {
      const result = await prepareHummingInput(store, engine, { ...source, signal: abort.signal,
        onProgress: value => { if (token === serial) el("progress").value = value; } });
      if (token !== serial || abort.signal.aborted) return;
      session = result; const preview = result.preview;
      el("count").textContent = `${preview.notes.length} 个音符`;
      el("range").textContent = `${pitchName(preview.minPitch)}–${pitchName(preview.maxPitch)} · ${preview.durationSec.toFixed(1)} 秒`;
      el("notes").innerHTML = preview.notes.map(note => `<tr><td>${pitchName(note.pitch)}</td><td>${note.startSec.toFixed(2)}</td><td>${note.durationSec.toFixed(2)}</td></tr>`).join("");
      el("result").hidden = false; el("status").textContent = "识别完成，待确认";
    } catch (error) { if (token === serial) showError(error); }
    finally { if (token === serial) { phase = "idle"; renderControls(); } }
  });
  listen(el("publish"), "click", async () => {
    if (phase !== "idle" || !session) return;
    if (!el("start").value.trim()) { el("status").textContent = "请填写有效起始拍"; return; }
    const token = serial;
    phase = "publishing"; renderControls(); el("status").textContent = "正在保存原音频与 MIDI";
    try {
      const result = await session.publish({ startBeat: Number(el("start").value) });
      if (token !== serial || !dialog.isConnected) return;
      close(); notifySuccess(`已新建哼唱 MIDI 轨 · ${result.noteCount} 个音符`);
    } catch (error) { if (token === serial && dialog.isConnected) { showError(error); phase = "idle"; renderControls(); } }
  });
  const unsubscribe = store.subscribe(() => {
    if (dialog.open && phase !== "publishing" && store.project !== openedProject) { close(); notifyInfo("工程已切换，哼唱任务已取消"); }
  });
  const dispose = () => { cancelTask(); clearSource(); lifetime.abort(); unsubscribe?.(); dialog.remove(); mounted.delete(button); };
  mounted.set(button, dispose); renderControls();
  return dispose;
}
