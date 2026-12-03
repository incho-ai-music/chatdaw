import { CHORD_ROOTS, chordLabel } from "../midi/chord-track.js";
import { addChordEvent, updateChordEvent, deleteChordEvent, transposeChordTrack, captureChordTrackTarget } from "../editing/chord-track.js";
import { escapeHtml } from "./dom.js";
import { notifyError } from "./notify.js";
import { initAnalysisChordTrack } from "./analysis-chord-track.js";
import { initChordCopy } from "./chord-copy.js";

export function initChordTrack(store, engine, { scrollEl, headersEl, pxPerBeat, timelineBeats, accompaniment }) {
  const analysisImport = initAnalysisChordTrack(store, engine);
  const chordCopy = initChordCopy(store);
  const body = scrollEl.parentElement, band = document.createElement("section");
  band.className = "chord-conductor"; band.hidden = true; band.setAttribute("aria-label", "工程和弦轨");
  band.innerHTML = `<div class="chord-track-head"><strong>和弦</strong><button type="button" data-chord-add title="添加和弦" aria-label="添加和弦">＋</button><button type="button" data-chord-import title="从音乐分析导入和弦">导入</button><button type="button" data-chord-copy title="复制或重复和弦区间">复制</button><button type="button" data-chord-transpose title="整条和弦轨移调">移调</button><button type="button" data-chord-accompaniment title="从工程和弦轨创建伴奏">伴奏</button></div><div class="chord-track-scroll"><div class="chord-track-events"></div></div>`;
  body.prepend(band);
  const viewport = band.querySelector(".chord-track-scroll"), canvas = band.querySelector(".chord-track-events");
  const dialog = document.createElement("dialog"); dialog.className = "reference-dialog chord-track-dialog"; dialog.setAttribute("aria-labelledby", "chord-track-title");
  dialog.innerHTML = `<header><h2 id="chord-track-title">和弦</h2><button type="button" data-chord-close title="关闭" aria-label="关闭和弦编辑">×</button></header><form>
    <div data-chord-fields class="reference-options"><label>根音<select data-chord-root><option value="">N.C.</option>${CHORD_ROOTS.map(root => `<option value="${root}">${root}</option>`).join("")}</select></label><label>性质<select data-chord-quality><option value="major">大三和弦</option><option value="minor">小三和弦</option><option value="major7">大七和弦</option><option value="minor7">小七和弦</option><option value="dominant7">属七和弦</option></select></label><label>起始拍<input type="number" data-chord-start min="0" max="1000000" step="any" required></label><label>时值 / 拍<input type="number" data-chord-duration min="0.0625" max="4096" step="any" required></label></div>
    <label data-chord-transpose-fields hidden>整轨移调 / 半音<input data-chord-semitones type="number" min="-12" max="12" step="1" value="1"></label>
    <p data-chord-status role="status" aria-live="polite"></p><footer><button type="button" data-chord-delete>删除和弦</button><button type="button" data-chord-cancel>取消</button><button type="submit" class="primary" data-chord-save>保存</button></footer></form>`;
  document.body.append(dialog);
  const el = key => dialog.querySelector(`[data-chord-${key}]`);
  let visibility = null, selected = null, gesture = null, lastKey = "", lastProject = null, target = null, editingId = null, transpose = false;
  function close() { dialog.close(); target = null; }
  function open(event = null, transposeMode = false) {
    target = captureChordTrackTarget(store); editingId = event?.id || null; transpose = transposeMode;
    el("fields").hidden = transpose; el("transpose-fields").hidden = !transpose; el("delete").hidden = !editingId || transpose;
    document.getElementById("chord-track-title").textContent = transpose ? "和弦轨移调" : editingId ? "编辑和弦" : "添加和弦";
    el("root").value = event ? event.root || "" : "C"; el("quality").value = event?.quality === "none" ? "major" : event?.quality || "major";
    el("quality").disabled = !el("root").value;
    const end = store.project.chordTrack?.events.at(-1);
    el("start").value = String(event?.startBeat ?? (end ? end.startBeat + end.durationBeats : Math.max(0, engine.getPlayheadBeat())));
    el("duration").value = String(event?.durationBeats ?? 4); el("semitones").value = "1"; el("status").textContent = "";
    el("start").required = el("duration").required = !transpose; el("semitones").required = transpose;
    dialog.showModal();
  }
  const action = fn => { try { fn(); close(); } catch (error) { el("status").textContent = error.message; } };
  dialog.querySelector("form").onsubmit = event => {
    event.preventDefault(); action(() => {
      if (transpose) return transposeChordTrack(store, Number(el("semitones").value), { assertCurrent: target });
      const chord = { root: el("root").value || null, quality: el("root").value ? el("quality").value : "none", startBeat: Number(el("start").value), durationBeats: Number(el("duration").value) };
      if (editingId) updateChordEvent(store, editingId, chord, { assertCurrent: target });
      else addChordEvent(store, chord, { assertCurrent: target });
    });
  };
  el("delete").onclick = () => action(() => deleteChordEvent(store, editingId, { assertCurrent: target }));
  el("root").onchange = () => { el("quality").disabled = !el("root").value; };
  el("close").onclick = el("cancel").onclick = close;
  dialog.addEventListener("cancel", event => { event.preventDefault(); close(); });
  dialog.addEventListener("keydown", event => event.stopPropagation());
  band.querySelector("[data-chord-add]").onclick = () => open();
  band.querySelector("[data-chord-import]").onclick = () => analysisImport.open();
  band.querySelector("[data-chord-copy]").onclick = () => chordCopy.open();
  band.querySelector("[data-chord-transpose]").onclick = () => open(null, true);
  band.querySelector("[data-chord-accompaniment]").onclick = () => accompaniment.open({ chordTrack: true });
  document.getElementById("btn-chord-track")?.addEventListener("click", () => {
    visibility = band.hidden; render(); if (visibility && !store.project.chordTrack?.events.length) open();
  });
  scrollEl.addEventListener("scroll", () => { viewport.scrollLeft = scrollEl.scrollLeft; }, { passive: true });
  viewport.addEventListener("scroll", () => { scrollEl.scrollLeft = viewport.scrollLeft; }, { passive: true });
  viewport.addEventListener("wheel", event => { if (event.ctrlKey || event.metaKey || event.altKey) return; if (event.deltaX || event.shiftKey) { event.preventDefault(); scrollEl.scrollLeft += event.deltaX || event.deltaY; viewport.scrollLeft = scrollEl.scrollLeft; } }, { passive: false });
  function select(id) { selected = id; for (const node of canvas.children) node.setAttribute("aria-pressed", String(node.dataset.chordId === id)); }
  function cancelGesture() { if (!gesture) return; const g = gesture; gesture = null; g.node.style.left = `${g.event.startBeat * g.scale}px`; g.node.style.width = `${g.event.durationBeats * g.scale}px`; if (g.node.hasPointerCapture(g.pointerId)) g.node.releasePointerCapture(g.pointerId); }
  canvas.addEventListener("pointerdown", event => {
    const node = event.target.closest("[data-chord-id]"); if (!node || event.button !== 0) return;
    const chord = store.project.chordTrack?.events.find(e => e.id === node.dataset.chordId); if (!chord) return;
    select(chord.id); node.focus({ preventScroll: true });
    gesture = { node, event: { ...chord }, scale: pxPerBeat(), x: event.clientX, pointerId: event.pointerId,
      resize: !!event.target.closest(".chord-resize"), changed: false, assertCurrent: captureChordTrackTarget(store) };
    node.setPointerCapture(event.pointerId); event.preventDefault();
  });
  canvas.addEventListener("pointermove", event => {
    const g = gesture; if (!g || g.pointerId !== event.pointerId || Math.abs(event.clientX - g.x) < 4 && !g.changed) return;
    g.changed = true;
    const delta = (event.clientX - g.x) / g.scale, grid = Number(store.project.gridDivision) || 0.25;
    const snap = beat => store.project.snap && !event.altKey ? Math.round(beat / grid) * grid : beat;
    g.changes = g.resize ? { durationBeats: Math.max(1 / 16, snap(g.event.startBeat + g.event.durationBeats + delta) - g.event.startBeat) }
      : { startBeat: Math.max(0, snap(g.event.startBeat + delta)) };
    g.node.style.left = `${(g.changes.startBeat ?? g.event.startBeat) * g.scale}px`;
    g.node.style.width = `${(g.changes.durationBeats ?? g.event.durationBeats) * g.scale}px`;
  });
  canvas.addEventListener("pointerup", event => {
    const g = gesture; if (!g || g.pointerId !== event.pointerId) return; cancelGesture();
    if (g.changed) try { updateChordEvent(store, g.event.id, g.changes, { assertCurrent: g.assertCurrent }); } catch (error) { notifyError(error.message); }
  });
  canvas.addEventListener("pointercancel", cancelGesture); canvas.addEventListener("lostpointercapture", cancelGesture);
  canvas.addEventListener("dblclick", event => { const node = event.target.closest("[data-chord-id]"); if (node) open(store.project.chordTrack.events.find(e => e.id === node.dataset.chordId)); });
  canvas.addEventListener("contextmenu", event => { const node = event.target.closest("[data-chord-id]"); if (node) { event.preventDefault(); open(store.project.chordTrack.events.find(e => e.id === node.dataset.chordId)); } });
  band.addEventListener("keydown", event => {
    event.stopPropagation();
    if (event.ctrlKey || event.metaKey) {
      const key = event.key.toLowerCase();
      if (["z", "y", "s"].includes(key)) { event.preventDefault(); if (key === "s") store.persistMeta(); else if (key === "y" || event.shiftKey) store.redo(); else store.undo(); }
      return;
    }
    if (event.key === "Escape") cancelGesture();
    const chord = store.project.chordTrack?.events.find(e => e.id === selected);
    if (event.target.closest("[data-chord-id]") && chord) {
      if (event.key === "Enter") { event.preventDefault(); open(chord); }
      if (["Delete", "Backspace"].includes(event.key)) { event.preventDefault(); try { deleteChordEvent(store, chord.id); } catch (error) { notifyError(error.message); } }
    }
  });
  function render() {
    const events = store.project.chordTrack?.events || [], scale = pxPerBeat(), width = timelineBeats() * scale;
    band.hidden = visibility === false || (!events.length && visibility !== true);
    body.classList.toggle("has-chord-conductor", !band.hidden);
    body.closest(".layout")?.classList.toggle("chord-track-visible", !band.hidden);
    document.getElementById("btn-chord-track")?.setAttribute("aria-pressed", String(!band.hidden));
    band.style.setProperty("--chord-head-width", `${headersEl.getBoundingClientRect().width}px`);
    band.querySelector("[data-chord-copy]").disabled = band.querySelector("[data-chord-transpose]").disabled = band.querySelector("[data-chord-accompaniment]").disabled = !events.length;
    const key = JSON.stringify([events, scale, width]);
    if (key !== lastKey || lastProject !== store.project) {
      cancelGesture(); lastKey = key; lastProject = store.project;
      canvas.style.width = `${width}px`;
      canvas.replaceChildren(...events.map(chord => {
        const node = document.createElement("button"); node.type = "button"; node.className = "chord-event"; node.dataset.chordId = chord.id;
        node.style.left = `${chord.startBeat * scale}px`; node.style.width = `${chord.durationBeats * scale}px`;
        node.title = `${chordLabel(chord)} · ${chord.startBeat}–${chord.startBeat + chord.durationBeats} 拍`; node.setAttribute("aria-label", node.title); node.setAttribute("aria-pressed", String(selected === chord.id));
        node.innerHTML = `<span>${escapeHtml(chordLabel(chord))}</span><span class="chord-resize" aria-hidden="true"></span>`; return node;
      }));
    }
    viewport.scrollLeft = scrollEl.scrollLeft;
  }
  new ResizeObserver(() => band.style.setProperty("--chord-head-width", `${headersEl.getBoundingClientRect().width}px`)).observe(headersEl);
  return { render };
}
