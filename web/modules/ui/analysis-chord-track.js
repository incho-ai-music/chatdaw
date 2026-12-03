import { prepareAnalysisChordTrack } from "../editing/chord-track.js";
import { chordLabel } from "../midi/chord-track.js";
import { escapeHtml } from "./dom.js";
import { notifyError, notifySuccess } from "./notify.js";

const instances = new WeakMap();
export function initAnalysisChordTrack(store, engine) {
  if (instances.has(store)) return instances.get(store);
  const dialog = document.createElement("dialog"); dialog.className = "reference-dialog analysis-chord-track-dialog";
  dialog.setAttribute("aria-labelledby", "analysis-chord-track-title");
  dialog.innerHTML = `<header><h2 id="analysis-chord-track-title">分析和弦导入</h2><button type="button" data-harmony-close aria-label="关闭和弦导入" title="关闭">×</button></header>
    <label>分析素材<select data-harmony-file aria-label="导入和弦的分析素材"></select></label>
    <div class="reference-options"><label>来源范围<select data-harmony-clip aria-label="和弦导入来源范围"></select></label><label>落点 / 起始拍<input data-harmony-start type="number" min="0" max="1000000" step="any" value="0"></label></div>
    <button type="button" data-harmony-preview>预览和弦</button><div data-harmony-summary></div><p data-harmony-warnings hidden></p>
    <div class="analysis-chord-preview" data-harmony-result hidden><table><thead><tr><th>和弦</th><th>开始 / 拍</th><th>结束 / 拍</th></tr></thead><tbody data-harmony-events></tbody></table></div>
    <p data-harmony-status role="status" aria-live="polite"></p><footer><button type="button" data-harmony-cancel>取消</button><button type="button" class="primary" data-harmony-publish disabled>确认追加和弦轨</button></footer>`;
  document.body.append(dialog);
  const el = key => dialog.querySelector(`[data-harmony-${key}]`);
  let session = null, project = null, publishing = false;
  function invalidate(message = "") { session = null; el("publish").disabled = true; el("summary").textContent = ""; el("warnings").textContent = ""; el("warnings").hidden = true; el("events").replaceChildren(); el("result").hidden = true; el("status").textContent = message; }
  function close() { invalidate(); dialog.close(); }
  function clips() {
    const options = store.project.tracks.flatMap(track => (track.clips || []).filter(clip => clip.fileId === el("file").value).map(clip => `<option value="${escapeHtml(clip.id)}">${escapeHtml(track.name)} · 第 ${Number(clip.startBeat).toFixed(2)} 拍 · ${Number(clip.durationSec).toFixed(2)} 秒</option>`));
    el("clip").innerHTML = '<option value="">整份素材</option>' + options.join("");
  }
  dialog.addEventListener("input", event => { if (event.target.matches("input,select")) invalidate(); });
  dialog.addEventListener("change", event => {
    if (event.target === el("file")) { clips(); el("start").value = "0"; }
    if (event.target === el("clip")) el("start").value = String(store.findClip(el("clip").value)?.clip.startBeat || 0);
    if (event.target.matches("input,select")) invalidate();
  });
  dialog.addEventListener("keydown", event => event.stopPropagation());
  el("preview").onclick = () => {
    invalidate();
    try {
      if (!el("file").value || el("start").value === "") throw new Error("请选择分析素材并填写落点");
      const next = prepareAnalysisChordTrack(store, { fileId: el("file").value, ...(el("clip").value ? { clipId: el("clip").value } : {}), startBeat: Number(el("start").value) });
      const p = next.preview;
      el("summary").textContent = `${p.fileName} · ${p.clipId ? p.trackName : "整份素材"} · 源 ${p.sourceStartSec.toFixed(2)}–${p.sourceEndSec.toFixed(2)} 秒 · 追加 ${p.events.length} 段（休止 ${p.restCount}）· ${p.startBeat.toFixed(2)}–${p.endBeat.toFixed(2)} 拍`;
      el("warnings").textContent = p.warnings.join("；"); el("warnings").hidden = !p.warnings.length;
      el("events").innerHTML = p.events.map(event => `<tr><td>${escapeHtml(chordLabel(event))}</td><td>${event.startBeat.toFixed(3)}</td><td>${(event.startBeat + event.durationBeats).toFixed(3)}</td></tr>`).join("");
      session = next; el("result").hidden = false; el("publish").disabled = false; el("status").textContent = "分析结果（估算）· 待确认";
    } catch (error) { el("status").textContent = error.message; }
  };
  el("publish").onclick = () => {
    if (!session || publishing) return;
    publishing = true; el("publish").disabled = true;
    try { const result = session.publish(); close(); notifySuccess(`已追加 ${result.addedCount} 段工程和弦`); }
    catch (error) {
      try { session.assertCurrent(); el("publish").disabled = false; el("status").textContent = error.message; }
      catch { invalidate(error.message); }
    } finally { publishing = false; }
  };
  el("close").onclick = el("cancel").onclick = close;
  dialog.addEventListener("cancel", event => { event.preventDefault(); close(); });
  store.subscribe(() => {
    if (!dialog.open || publishing) return;
    if (store.project !== project) { close(); return; }
    if (session) try { session.assertCurrent(); } catch (error) { invalidate(error.message); }
  });
  const api = { open({ fileId, clipId } = {}) {
    invalidate(); project = store.project;
    const files = project.files.filter(file => file.musicAnalysis?.chords?.length);
    if (fileId && !files.some(file => file.id === fileId) || clipId && (!fileId || store.findClip(clipId)?.clip.fileId !== fileId)) { notifyError("目标分析素材或片段已变化，请重新选择"); return; }
    el("file").innerHTML = '<option value="">选择已分析素材</option>' + files.map(file => `<option value="${escapeHtml(file.id)}">${escapeHtml(file.name)}</option>`).join("");
    el("file").value = fileId || ""; clips(); el("clip").value = clipId || "";
    el("start").value = String(clipId ? store.findClip(clipId).clip.startBeat : 0);
    el("preview").disabled = !files.length;
    if (!files.length) el("status").textContent = "暂无和弦分析结果";
    engine.pause(); dialog.showModal();
  } };
  instances.set(store, api); return api;
}
