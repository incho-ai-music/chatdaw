import { prepareChordRangeCopy } from "../editing/chord-track.js";
import { chordLabel } from "../midi/chord-track.js";
import { escapeHtml } from "./dom.js";
import { notifySuccess, notifyError } from "./notify.js";

const instances = new WeakMap();
export function initChordCopy(store) {
  if (instances.has(store)) return instances.get(store);
  const dialog = document.createElement("dialog"); dialog.className = "reference-dialog chord-copy-dialog"; dialog.setAttribute("aria-labelledby", "chord-copy-title");
  dialog.innerHTML = `<header><h2 id="chord-copy-title">复制和弦进行</h2><button type="button" data-copy-close title="关闭" aria-label="关闭和弦复制">×</button></header>
    <div class="reference-options"><label>来源开始 / 拍<input data-copy-source-start type="number" min="0" max="1000000" step="any"></label><label>来源结束 / 拍<input data-copy-source-end type="number" min="0" max="1000000" step="any"></label></div>
    <div class="reference-options"><button type="button" data-copy-selection title="只采用当前时间选区的边界，来源仍为工程和弦轨">采用时间范围</button><button type="button" data-copy-all>整条和弦轨</button></div>
    <div class="reference-options"><label>目标开始 / 拍<input data-copy-start type="number" min="0" max="1000000" step="any"></label><label>新增副本 / 次<input data-copy-copies type="number" min="1" max="32" step="1" value="1"></label></div>
    <button type="button" data-copy-preview>预览复制</button><div data-copy-summary></div>
    <div class="analysis-chord-preview" data-copy-result hidden><table><thead><tr><th>和弦</th><th>开始 / 拍</th><th>结束 / 拍</th></tr></thead><tbody data-copy-events></tbody></table></div>
    <p data-copy-status role="status" aria-live="polite"></p><footer><button type="button" data-copy-cancel>取消</button><button type="button" class="primary" data-copy-publish disabled>确认追加副本</button></footer>`;
  document.body.append(dialog);
  const el = key => dialog.querySelector(`[data-copy-${key}]`);
  let project = null, session = null, publishing = false, defaultTarget = 0;
  function controls() { const s = store.project.timeSelection; el("selection").disabled = !s?.enabled || !Number.isFinite(s.startBeat) || !Number.isFinite(s.endBeat) || s.startBeat < 0 || s.endBeat <= s.startBeat; }
  function invalidate(message = "") { session = null; el("publish").disabled = true; el("result").hidden = true; el("events").replaceChildren(); el("summary").textContent = ""; el("status").textContent = message; controls(); }
  function close() { invalidate(); dialog.close(); }
  function source(start, end) {
    el("source-start").value = String(start); el("source-end").value = String(end);
    if (el("start").value !== "" && Number(el("start").value) === defaultTarget) el("start").value = String(end);
    defaultTarget = end; invalidate();
  }
  dialog.addEventListener("input", event => {
    if (event.target === el("source-end") && el("source-end").value !== "") {
      const end = Number(el("source-end").value); if (Number(el("start").value) === defaultTarget) el("start").value = String(end); defaultTarget = end;
    }
    if (event.target.matches("input")) invalidate();
  });
  dialog.addEventListener("keydown", event => event.stopPropagation());
  el("selection").onclick = () => { const s = store.project.timeSelection; if (s?.enabled) source(s.startBeat, s.endBeat); };
  el("all").onclick = () => { const events = store.project.chordTrack?.events || []; if (events.length) source(events[0].startBeat, events.at(-1).startBeat + events.at(-1).durationBeats); };
  el("preview").onclick = () => {
    invalidate();
    try {
      const number = key => el(key).value === "" ? NaN : Number(el(key).value);
      const next = prepareChordRangeCopy(store, { sourceRange: { startBeat: number("source-start"), endBeat: number("source-end") }, startBeat: number("start"), copies: number("copies") }), p = next.preview;
      el("summary").textContent = `来源 ${p.sourceRange.startBeat.toFixed(2)}–${p.sourceRange.endBeat.toFixed(2)} 拍 · ${p.sourceCount} 段 · 新增 ${p.copies} 份（不含原段）/ ${p.events.length} 段 · 目标 ${p.startBeat.toFixed(2)}–${p.endBeat.toFixed(2)} 拍`;
      el("events").innerHTML = p.events.map(e => `<tr><td>${escapeHtml(chordLabel(e))}</td><td>${e.startBeat.toFixed(3)}</td><td>${(e.startBeat + e.durationBeats).toFixed(3)}</td></tr>`).join("");
      session = next; el("result").hidden = false; el("publish").disabled = false; el("status").textContent = "待确认";
    } catch (error) { el("status").textContent = error.message; }
  };
  el("publish").onclick = () => {
    if (!session || publishing) return; publishing = true; el("publish").disabled = true;
    try { const result = session.publish(); close(); notifySuccess(`已新增 ${result.copies} 份和弦副本 · ${result.addedCount} 段`); }
    catch (error) { try { session.assertCurrent(); el("publish").disabled = false; el("status").textContent = error.message; } catch { invalidate(error.message); } }
    finally { publishing = false; }
  };
  el("close").onclick = el("cancel").onclick = close; dialog.addEventListener("cancel", event => { event.preventDefault(); close(); });
  store.subscribe(() => { if (!dialog.open || publishing) return; if (store.project !== project) return close(); controls(); if (session) try { session.assertCurrent(); } catch (error) { invalidate(error.message); } });
  const api = { open() {
    const events = store.project.chordTrack?.events || []; if (!events.length) { notifyError("工程和弦轨为空，请先添加和弦"); return; }
    invalidate(); project = store.project; const end = events.at(-1).startBeat + events.at(-1).durationBeats;
    el("source-start").value = String(events[0].startBeat); el("source-end").value = String(end); el("start").value = String(end); el("copies").value = "1"; defaultTarget = end; dialog.showModal();
  } };
  instances.set(store, api); return api;
}
