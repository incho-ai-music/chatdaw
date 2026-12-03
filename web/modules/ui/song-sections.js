import { addSongSection, updateSongSection, deleteSongSection, captureSongSectionsTarget, selectSongSectionRange } from "../editing/song-sections.js";
import { escapeHtml } from "./dom.js";
import { notifyError } from "./notify.js";

const types = [["intro", "前奏"], ["verse", "主歌"], ["prechorus", "预副歌"], ["chorus", "副歌"], ["bridge", "桥段"], ["instrumental", "间奏"], ["outro", "尾奏"], ["custom", "自定义"]];

export function initSongSections(store, engine, { scrollEl, headersEl, pxPerBeat, timelineBeats, accompaniment }) {
  const body = scrollEl.parentElement, band = document.createElement("section");
  band.className = "song-sections-band"; band.hidden = true; band.setAttribute("aria-label", "工程曲式段落");
  band.innerHTML = `<div class="song-sections-head"><strong>段落</strong><button type="button" data-section-add title="添加曲式段落" aria-label="添加曲式段落">＋</button><button type="button" data-section-locate title="将播放头定位到所选段落开始">定位</button><button type="button" data-section-range title="将所选段落设为全局时间选区，不修改音频或 MIDI">时间范围</button><button type="button" data-section-accompaniment title="从所选段落内的工程和弦准备伴奏">伴奏</button></div><div class="song-sections-scroll"><div class="song-sections-events"></div></div>`;
  body.prepend(band);
  const viewport = band.querySelector(".song-sections-scroll"), canvas = band.querySelector(".song-sections-events");
  const dialog = document.createElement("dialog"); dialog.className = "reference-dialog song-section-dialog"; dialog.setAttribute("aria-labelledby", "song-section-title");
  dialog.innerHTML = `<header><h2 id="song-section-title">添加段落</h2><button type="button" data-section-close title="关闭" aria-label="关闭段落编辑">×</button></header><form>
    <div class="reference-options"><label>类型<select data-section-type>${types.map(([value, name]) => `<option value="${value}">${name}</option>`).join("")}</select></label><label>名称<input data-section-name required autocomplete="off"></label></div>
    <div class="reference-options"><label>开始 / 拍<input data-section-start type="number" min="0" max="1000000" step="any" required></label><label>结束 / 拍<input data-section-end type="number" min="0" max="1000000" step="any" required></label></div>
    <button type="button" data-section-selection title="只复制当前时间选区边界，不跟随后续选择变化">采用当前时间范围</button>
    <p data-section-status role="status" aria-live="polite"></p><footer><button type="button" data-section-delete>删除段落</button><button type="button" data-section-cancel>取消</button><button type="submit" class="primary" data-section-save>保存段落</button></footer></form>`;
  document.body.append(dialog);
  const el = key => dialog.querySelector(`[data-section-${key}]`);
  let selected = null, visibility = null, projectId = null, target = null, editingId = null, publishing = false, lastKey = "";
  function current() { return store.project.songSections?.events.find(e => e.id === selected); }
  function close() { dialog.close(); target = null; }
  function selectionControls() {
    const s = store.project.timeSelection;
    el("selection").disabled = !s?.enabled || !Number.isFinite(s.startBeat) || !Number.isFinite(s.endBeat) || s.startBeat < 0 || s.endBeat <= s.startBeat;
  }
  function open(section = null) {
    target = captureSongSectionsTarget(store); editingId = section?.id || null;
    dialog.querySelector("h2").textContent = section ? "编辑段落" : "添加段落";
    el("type").value = section?.type || "intro"; el("name").value = section?.name || "前奏";
    const last = store.project.songSections?.events.at(-1), start = section?.startBeat ?? (last ? last.startBeat + last.durationBeats : Math.max(0, engine.getPlayheadBeat()));
    el("start").value = String(start); el("end").value = String(start + (section?.durationBeats ?? 16));
    el("delete").hidden = !editingId; el("save").disabled = el("delete").disabled = false; el("status").textContent = "";
    selectionControls(); dialog.showModal();
  }
  function action(fn) {
    publishing = true;
    try { fn(); close(); } catch (error) { el("status").textContent = error.message; }
    finally { publishing = false; }
  }
  dialog.querySelector("form").onsubmit = event => {
    event.preventDefault(); action(() => {
      const startBeat = el("start").value === "" ? NaN : Number(el("start").value), end = el("end").value === "" ? NaN : Number(el("end").value);
      const fields = { type: el("type").value, name: el("name").value.trim(), startBeat, durationBeats: end - startBeat };
      if (editingId) updateSongSection(store, editingId, fields, { assertCurrent: target });
      else addSongSection(store, fields, { assertCurrent: target });
    });
  };
  el("type").onchange = () => { if (types.some(([, name]) => name === el("name").value) || !el("name").value.trim()) el("name").value = types.find(([type]) => type === el("type").value)[1]; };
  el("selection").onclick = () => { const s = store.project.timeSelection; if (!el("selection").disabled) { el("start").value = String(s.startBeat); el("end").value = String(s.endBeat); } };
  el("delete").onclick = () => action(() => deleteSongSection(store, editingId, { assertCurrent: target }));
  el("close").onclick = el("cancel").onclick = close;
  dialog.addEventListener("keydown", event => event.stopPropagation());
  dialog.addEventListener("cancel", event => { event.preventDefault(); close(); });
  band.querySelector("[data-section-add]").onclick = () => open();
  band.querySelector("[data-section-locate]").onclick = () => { const section = current(); if (section) engine.setPlayheadBeat(section.startBeat); };
  band.querySelector("[data-section-range]").onclick = () => { try { if (selected) selectSongSectionRange(store, selected); } catch (error) { notifyError(error.message); } };
  band.querySelector("[data-section-accompaniment]").onclick = () => { if (current()) accompaniment.open({ sectionId: selected }); };
  function updateSelection() {
    band.querySelector("[data-section-locate]").disabled = band.querySelector("[data-section-range]").disabled = !current();
    band.querySelector("[data-section-accompaniment]").disabled = !current() || !accompaniment;
    for (const node of canvas.children) node.setAttribute("aria-pressed", String(node.dataset.sectionId === selected));
  }
  function select(id) { selected = id; updateSelection(); }
  canvas.addEventListener("click", event => { const node = event.target.closest("[data-section-id]"); select(node?.dataset.sectionId || null); });
  canvas.addEventListener("dblclick", event => { const node = event.target.closest("[data-section-id]"); if (node) open(store.project.songSections.events.find(e => e.id === node.dataset.sectionId)); });
  canvas.addEventListener("contextmenu", event => { const node = event.target.closest("[data-section-id]"); if (node) { event.preventDefault(); select(node.dataset.sectionId); open(current()); } });
  band.addEventListener("keydown", event => {
    event.stopPropagation();
    if (event.metaKey || event.ctrlKey) {
      const key = event.key.toLowerCase();
      if (["z", "y", "s"].includes(key)) { event.stopPropagation(); event.preventDefault(); if (key === "s") store.persistMeta(); else if (key === "y" || event.shiftKey) store.redo(); else store.undo(); }
      return;
    }
    if (event.key === "Escape") { event.stopPropagation(); select(null); }
    if (["Delete", "Backspace"].includes(event.key)) event.preventDefault();
    const focused = event.target.closest("[data-section-id]");
    if (focused && ["Enter", "Delete", "Backspace"].includes(event.key)) {
      event.preventDefault(); event.stopPropagation(); select(focused.dataset.sectionId); if (current()) open(current());
    }
  });
  document.getElementById("btn-song-sections")?.addEventListener("click", () => { visibility = band.hidden; render(); if (visibility && !store.project.songSections?.events.length) open(); });
  scrollEl.addEventListener("scroll", () => { viewport.scrollLeft = scrollEl.scrollLeft; }, { passive: true });
  viewport.addEventListener("scroll", () => { scrollEl.scrollLeft = viewport.scrollLeft; }, { passive: true });
  viewport.addEventListener("wheel", event => { if (event.ctrlKey || event.metaKey || event.altKey) return; if (event.deltaX || event.shiftKey) { event.preventDefault(); scrollEl.scrollLeft += event.deltaX || event.deltaY; viewport.scrollLeft = scrollEl.scrollLeft; } }, { passive: false });
  function render() {
    if (projectId !== store.project.id) { projectId = store.project.id; visibility = null; selected = null; }
    const events = store.project.songSections?.events || [], scale = pxPerBeat(), width = timelineBeats() * scale;
    if (!events.some(e => e.id === selected)) selected = null;
    band.hidden = visibility === false || (!events.length && visibility !== true); body.classList.toggle("has-song-sections", !band.hidden);
    body.closest(".layout")?.classList.toggle("song-sections-visible", !band.hidden);
    document.getElementById("btn-song-sections")?.setAttribute("aria-pressed", String(!band.hidden));
    band.style.setProperty("--section-head-width", `${headersEl.getBoundingClientRect().width}px`);
    const key = JSON.stringify([events, scale, width]);
    if (key !== lastKey) {
      lastKey = key; canvas.style.width = `${width}px`;
      canvas.innerHTML = events.map(section => `<button type="button" class="song-section-event" data-section-id="${escapeHtml(section.id)}" data-section-type="${section.type}" style="left:${section.startBeat * scale}px;width:${section.durationBeats * scale}px" title="${escapeHtml(section.name)} · ${section.startBeat}–${section.startBeat + section.durationBeats} 拍" aria-label="${escapeHtml(section.name)} · ${section.startBeat}–${section.startBeat + section.durationBeats} 拍"><span>${escapeHtml(section.name)}</span></button>`).join("");
    }
    updateSelection();
    viewport.scrollLeft = scrollEl.scrollLeft;
    if (dialog.open && !publishing) {
      selectionControls();
      try { target?.(); } catch (error) { el("save").disabled = el("delete").disabled = true; el("status").textContent = `${error.message}，请关闭后重新编辑`; }
    }
  }
  new ResizeObserver(() => band.style.setProperty("--section-head-width", `${headersEl.getBoundingClientRect().width}px`)).observe(headersEl);
  return { render };
}
