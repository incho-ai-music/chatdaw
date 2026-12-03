import { prepareAccompanimentDraft } from "../editing/accompaniment.js";
import { appendChordSequence, captureChordTrackTarget } from "../editing/chord-track.js";
import { resolveSongSection } from "../editing/song-sections.js";
import { escapeHtml } from "./dom.js";
import { notifySuccess, notifyInfo } from "./notify.js";
import { createAccompanimentComparison } from "./accompaniment-comparison.js";
const instances = new WeakMap(), roots = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const qualities = [["major", "大三和弦"], ["minor", "小三和弦"], ["major7", "大七和弦"], ["minor7", "小七和弦"], ["dominant7", "属七和弦"]];

export function initAccompaniment(store, engine) {
  if (instances.has(store)) return instances.get(store);
  const dialog = document.createElement("dialog"); dialog.className = "reference-dialog accompaniment-dialog";
  dialog.setAttribute("aria-labelledby", "accompaniment-title");
  dialog.innerHTML = `<header><h2 id="accompaniment-title">伴奏草稿</h2><button type="button" data-acc-close aria-label="关闭伴奏草稿" title="关闭">×</button></header>
    <div class="accompaniment-variants" role="group" aria-label="伴奏 A/B 草稿对比"><button type="button" data-acc-variant="A" aria-pressed="true" title="选择 A 草稿；切换会停止当前试听"><strong>A</strong><small>待准备</small></button><button type="button" data-acc-variant="B" aria-pressed="false" title="选择 B 草稿；两套草稿只确认当前选中的一套"><strong>B</strong><small>待准备</small></button></div>
    <label>来源<select data-acc-mode><option value="analysis">素材分析</option><option value="manual">手动和弦</option><option value="chord-track">工程和弦轨</option><option value="rhythm">节奏区间</option></select></label>
    <div data-acc-analysis><label>素材<select data-acc-file aria-label="和弦分析素材"></select></label><label>参考范围<select data-acc-clip aria-label="伴奏参考范围"></select></label></div>
    <div data-acc-rhythm hidden><label>时长 / 拍<input data-acc-length type="number" min="0.0625" max="4096" step="0.25" value="16"></label></div>
    <div data-acc-manual hidden><div class="accompaniment-chord-list"><table><thead><tr><th>根音</th><th>性质</th><th>时值 / 拍</th><th></th></tr></thead><tbody data-acc-chords></tbody></table></div><button type="button" data-acc-add title="增加和弦">＋ 和弦</button><button type="button" data-acc-save-chords>确认写入和弦轨</button></div>
    <p data-acc-track hidden></p>
    <div data-acc-track-range hidden><label>和弦范围<select data-acc-scope><option value="all">整条和弦轨</option><option value="range">指定区间</option><option value="section">曲式段落</option></select></label><label data-acc-section-fields hidden>来源段落<select data-acc-section></select></label><div data-acc-range-fields hidden class="reference-options"><label>来源开始 / 拍<input data-acc-range-start type="number" min="0" max="1000000" step="any" value="0"></label><label>来源结束 / 拍<input data-acc-range-end type="number" min="0" max="1000000" step="any" value="16"></label></div><button type="button" data-acc-use-selection title="仅采用当前时间选区的边界，来源仍为工程和弦轨">采用时间范围</button></div>
    <div class="reference-options"><label><span data-acc-start-label>起始拍</span><input data-acc-start type="number" min="0" max="1000000" step="0.25" value="0"></label><label>织体<select data-acc-style><option value="arpeggio">分解和弦</option><option value="sustain">长和弦</option><option value="pulse">节奏和弦</option></select></label><label>和弦音源<select data-acc-instrument><option value="piano">内置钢琴</option><option value="synth">内置合成器</option></select></label></div>
    <div class="reference-options"><label class="reference-check"><input data-acc-part="chords" type="checkbox" checked>和弦</label><label class="reference-check"><input data-acc-part="bass" type="checkbox" checked>合成贝斯</label><label class="reference-check"><input data-acc-part="drums" type="checkbox">电子鼓</label><label>力度<output data-acc-velocity-text></output><input data-acc-velocity type="range" min="0.1" max="1" step="0.01" value="0.72"></label></div>
    <div data-acc-drums hidden class="reference-options"><label>鼓组模板<select data-acc-pattern><option value="eighth">流行八分</option><option value="sixteenth">流行十六分</option></select></label><label>密度<select data-acc-density><option value="low">疏</option><option value="normal" selected>标准</option><option value="high">密</option></select></label></div>
    <button type="button" data-acc-prepare>准备试听</button><audio controls data-acc-audio hidden></audio>
    <div data-acc-summary></div><p data-acc-status role="status" aria-live="polite">待准备</p><footer><button type="button" data-acc-cancel>取消</button><button type="button" class="primary" data-acc-publish>确认新增伴奏轨</button></footer>`;
  document.body.append(dialog);
  const el = key => dialog.querySelector(`[data-acc-${key}]`);
  const comparison = createAccompanimentComparison();
  let session = null, url = null, serial = 0, project = null, phase = "idle", previousMode = null, chordTarget = null, defaultAnchor = 0, sectionSignature = null, agentChoice = null;
  function flavor() { return { style: el("style").value, instrument: el("instrument").value, velocity: el("velocity").value, pattern: el("pattern").value, density: el("density").value, parts: [...dialog.querySelectorAll("[data-acc-part]:checked")].map(n => n.dataset.accPart) }; }
  function restoreFlavor(settings) {
    if (!settings) return;
    for (const key of ["style", "instrument", "velocity", "pattern", "density"]) el(key).value = settings[key];
    const parts = el("mode").value === "rhythm" ? ["drums"] : settings.parts;
    for (const input of dialog.querySelectorAll("[data-acc-part]")) input.checked = parts.includes(input.dataset.accPart);
    controls();
  }
  function controls() {
    const busy = phase === "preparing" || phase === "publishing";
    for (const input of dialog.querySelectorAll("input, select, [data-acc-add], [data-acc-remove]")) input.disabled = busy;
    const rhythm = el("mode").value === "rhythm", drums = dialog.querySelector('[data-acc-part="drums"]').checked;
    if (rhythm) for (const input of dialog.querySelectorAll("[data-acc-part], [data-acc-style], [data-acc-instrument]")) input.disabled = true;
    el("drums").hidden = !drums;
    el("prepare").disabled = busy; el("publish").disabled = busy || !session;
    el("publish").textContent = `${agentChoice ? "采用草稿" : "确认新增伴奏轨"} · ${comparison.active}`;
    for (const state of comparison.states()) {
      const button = dialog.querySelector(`[data-acc-variant="${state.key}"]`); button.disabled = busy; button.setAttribute("aria-pressed", String(state.key === comparison.active)); button.querySelector("small").textContent = state.ready ? "已准备" : "待准备";
    }
    el("save-chords").disabled = busy;
    const selection = store.project.timeSelection;
    el("use-selection").disabled = busy || !selection?.enabled || !Number.isFinite(selection.startBeat) || !Number.isFinite(selection.endBeat) || selection.startBeat < 0 || selection.endBeat <= selection.startBeat;
    el("velocity-text").textContent = `${Math.round(Number(el("velocity").value) * 127)}/127`;
    dialog.querySelectorAll("[data-acc-root]").forEach(input => input.closest("tr").querySelector("[data-acc-quality]").disabled = busy || !input.value);
    if (agentChoice) {
      for (const input of dialog.querySelectorAll("[data-acc-mode],[data-acc-file],[data-acc-clip],[data-acc-start],[data-acc-length],[data-acc-scope],[data-acc-section],[data-acc-range-start],[data-acc-range-end],[data-acc-part],[data-acc-root],[data-acc-quality],[data-acc-duration],[data-acc-add],[data-acc-remove],[data-acc-use-selection],[data-acc-save-chords]")) input.disabled = true;
    }
    // Disabling the focused prepare button must not hand keyboard input to the DAW.
    if (dialog.open && !dialog.contains(document.activeElement)) el("close").focus();
  }
  function clearAudio() {
    el("audio").pause(); el("audio").removeAttribute("src"); el("audio").load(); el("audio").hidden = true;
    if (url) URL.revokeObjectURL(url); url = null;
  }
  function invalidate(all = false) {
    serial++; comparison.invalidate({ all }); comparison.setSettings(flavor()); session = null; phase = "idle";
    clearAudio(); el("summary").replaceChildren(); el("status").textContent = `待准备 · ${comparison.active}`; controls();
  }
  function close(result = null) {
    const choice = agentChoice; agentChoice = null; choice?.signal?.removeEventListener("abort", choice.cancel);
    invalidate(true); comparison.reset(); dialog.close(); dialog.querySelector("h2").textContent = "伴奏草稿";
    choice?.resolve(result);
  }
  function displayCandidate() {
    clearAudio(); const candidate = comparison.current(); session = candidate?.session || null; phase = candidate ? "ready" : "idle";
    if (!candidate) { el("summary").replaceChildren(); el("status").textContent = `待准备 · ${comparison.active}`; controls(); return; }
    const p = session.preview; url = URL.createObjectURL(candidate.rendered.blob); el("audio").src = url; el("audio").hidden = false;
    el("summary").textContent = `草稿 ${comparison.active} · ${p.sourceSection ? `段落 ${p.sourceSection.name} · ` : ""}${p.sourceRange ? `来源 ${p.sourceRange.startBeat.toFixed(2)}–${p.sourceRange.endBeat.toFixed(2)} 拍 · ` : ""}${p.chordCount ? `${p.chordCount} 段和弦 · ` : ""}${p.tracks.length} 条 MIDI 轨 · ${p.noteCount} 个音符 · ${p.sourceRange ? "输出 " : ""}${p.startBeat.toFixed(2)}–${p.endBeat.toFixed(2)} 拍`;
    el("status").textContent = `待确认 · ${comparison.active} · 试听 ${(p.previewStartBeat ?? p.startBeat).toFixed(2)}–${p.previewEndBeat.toFixed(2)} 拍 · ${candidate.rendered.durationSec.toFixed(2)} 秒`; controls();
  }
  for (const button of dialog.querySelectorAll("[data-acc-variant]")) button.onclick = () => {
    if (phase === "preparing" || phase === "publishing" || comparison.active === button.dataset.accVariant) return;
    serial++; comparison.setSettings(flavor()); comparison.select(button.dataset.accVariant); restoreFlavor(comparison.getSettings());
    try { comparison.assertCurrent(); displayCandidate(); } catch (error) { invalidate(true); el("status").textContent = error.message; }
  };
  function appendChord(root = "C", quality = "major", durationBeats = 4) {
    if (el("chords").children.length >= 256) return;
    const row = document.createElement("tr"); row.innerHTML = `<td><select data-acc-root aria-label="和弦根音"><option value="">N.C.</option>${roots.map(value => `<option value="${value}" ${value === root ? "selected" : ""}>${value}</option>`).join("")}</select></td><td><select data-acc-quality aria-label="和弦性质">${qualities.map(([value, label]) => `<option value="${value}" ${quality === value ? "selected" : ""}>${label}</option>`).join("")}</select></td><td><input data-acc-duration type="number" min="0.0625" max="128" step="0.0625" value="${durationBeats}" aria-label="和弦时值"></td><td><button type="button" data-acc-remove title="移除此和弦" aria-label="移除此和弦">×</button></td>`;
    el("chords").append(row);
  }
  function clips() {
    const fileId = el("file").value;
    el("clip").innerHTML = '<option value="">整份素材</option>' + store.project.tracks.flatMap(track => (track.clips || []).filter(clip => clip.fileId === fileId).map(clip => `<option value="${escapeHtml(clip.id)}">${escapeHtml(track.name)} · 第 ${Number(clip.startBeat).toFixed(2)} 拍 · ${Number(clip.durationSec).toFixed(2)} 秒</option>`)).join("");
  }
  function mode() {
    const value = el("mode").value;
    if (value === "rhythm" || previousMode === "rhythm") for (const input of dialog.querySelectorAll("[data-acc-part]")) input.checked = value === "rhythm" ? input.dataset.accPart === "drums" : input.dataset.accPart !== "drums";
    previousMode = value; el("analysis").hidden = value !== "analysis"; el("manual").hidden = value !== "manual"; el("rhythm").hidden = value !== "rhythm";
    el("track").hidden = value !== "chord-track";
    el("track").textContent = `工程和弦轨 · ${store.project.chordTrack?.events.length || 0} 段`;
    rangeControls();
    for (const input of dialog.querySelectorAll('[data-acc-style], [data-acc-instrument], [data-acc-part="chords"], [data-acc-part="bass"]')) input.closest("label").hidden = value === "rhythm";
  }
  function rangeControls() {
    el("track-range").hidden = el("mode").value !== "chord-track";
    el("range-fields").hidden = el("scope").value !== "range";
    el("section-fields").hidden = el("scope").value !== "section";
    el("start-label").textContent = el("mode").value === "chord-track" && el("scope").value !== "all" ? "输出起始 / 拍" : "起始拍";
  }
  function captureSection() { try { sectionSignature = JSON.stringify(resolveSongSection(store, el("section").value)); } catch { sectionSignature = null; } }
  function rangeAnchor() {
    let anchor;
    try { anchor = el("scope").value === "section" ? resolveSongSection(store, el("section").value).startBeat : el("scope").value === "range" ? (el("range-start").value === "" ? NaN : Number(el("range-start").value)) : store.project.chordTrack?.events[0]?.startBeat || 0; }
    catch { return; }
    if (!Number.isFinite(anchor)) return;
    if (el("start").value !== "" && Number(el("start").value) === defaultAnchor) el("start").value = String(anchor);
    defaultAnchor = anchor;
  }
  function read() {
    if (agentChoice) {
      agentChoice.assertCurrent();
      const input = { ...structuredClone(agentChoice.args), velocity: Number(el("velocity").value) };
      if (input.mode !== "rhythm") Object.assign(input, { style: el("style").value, instrument: el("instrument").value });
      if (input.mode === "rhythm" || input.parts?.includes("drums")) Object.assign(input, { drumPattern: el("pattern").value, drumDensity: el("density").value });
      return input;
    }
    const input = { mode: el("mode").value, startBeat: Number(el("start").value),
      parts: [...dialog.querySelectorAll("[data-acc-part]:checked")].map(input => input.dataset.accPart), velocity: Number(el("velocity").value) };
    if (el("start").value === "") throw new Error("请填写起始拍");
    if (input.mode === "rhythm") input.durationBeats = el("length").value === "" ? NaN : Number(el("length").value);
    else {
      Object.assign(input, { style: el("style").value, instrument: el("instrument").value });
      if (input.mode === "analysis") Object.assign(input, { fileId: el("file").value, ...(el("clip").value ? { clipId: el("clip").value } : {}) });
      else if (input.mode === "chord-track" && el("scope").value === "range") input.sourceRange = { startBeat: el("range-start").value === "" ? NaN : Number(el("range-start").value), endBeat: el("range-end").value === "" ? NaN : Number(el("range-end").value) };
      else if (input.mode === "chord-track" && el("scope").value === "section") {
        const section = resolveSongSection(store, el("section").value);
        if (!sectionSignature || JSON.stringify(section) !== sectionSignature) throw new Error("段落已变化，请关闭窗口后重新选择来源");
        input.sourceSectionId = section.id;
      }
      else if (input.mode === "manual") input.chords = [...el("chords").children].map(row => ({ root: row.querySelector("[data-acc-root]").value || null, quality: row.querySelector("[data-acc-root]").value ? row.querySelector("[data-acc-quality]").value : "none", durationBeats: row.querySelector("[data-acc-duration]").value === "" ? NaN : Number(row.querySelector("[data-acc-duration]").value) }));
    }
    if (input.parts.includes("drums")) Object.assign(input, { drumPattern: el("pattern").value, drumDensity: el("density").value });
    return input;
  }
  const isFlavor = node => node.matches("[data-acc-style],[data-acc-instrument],[data-acc-velocity],[data-acc-pattern],[data-acc-density],[data-acc-part]");
  dialog.addEventListener("input", event => { if (event.target === el("range-start")) rangeAnchor(); if (event.target.matches("input,select")) invalidate(!isFlavor(event.target)); });
  dialog.addEventListener("change", event => {
    if (event.target === el("mode")) { el("scope").value = "all"; mode(); if (el("mode").value === "chord-track") el("start").value = String(store.project.chordTrack?.events[0]?.startBeat || 0); defaultAnchor = Number(el("start").value); }
    if (event.target === el("scope")) { if (el("scope").value === "section") captureSection(); rangeControls(); rangeAnchor(); }
    if (event.target === el("section")) { captureSection(); rangeAnchor(); }
    if (event.target === el("file")) { clips(); el("start").value = "0"; }
    if (event.target === el("clip")) el("start").value = String(store.findClip(el("clip").value)?.clip.startBeat || 0);
    if (event.target.matches("input,select")) invalidate(!isFlavor(event.target));
  });
  el("use-selection").onclick = () => {
    const selection = store.project.timeSelection;
    if (!selection?.enabled) return;
    el("scope").value = "range"; el("range-start").value = String(selection.startBeat); el("range-end").value = String(selection.endBeat); rangeControls(); rangeAnchor(); invalidate(true);
  };
  el("add").onclick = () => { invalidate(true); appendChord(); controls(); };
  el("save-chords").onclick = () => {
    try { const input = read(); if (input.mode !== "manual") return; appendChordSequence(store, input.chords, input.startBeat, { assertCurrent: chordTarget }); close(); notifySuccess("和弦进行已写入工程和弦轨"); }
    catch (error) { el("status").textContent = error.message; }
  };
  el("chords").onclick = event => { const button = event.target.closest("[data-acc-remove]"); if (button) { invalidate(true); button.closest("tr").remove(); } };
  el("prepare").onclick = async () => {
    invalidate(); const current = serial, task = comparison.begin(flavor()); phase = "preparing"; el("status").textContent = `正在准备本地伴奏试听 · ${comparison.active}…`; controls();
    try {
      const next = prepareAccompanimentDraft(store, read(), { signal: task.signal }), rendered = await next.renderPreview(engine);
      if (serial !== current || !dialog.open || !comparison.complete(task, next, rendered)) return;
      displayCandidate();
    } catch (error) { if (serial === current) { comparison.fail(task); phase = "idle"; session = null; el("status").textContent = error.message; } }
    finally { if (serial === current) controls(); }
  };
  el("publish").onclick = () => {
    if (!session || phase !== "ready") return; phase = "publishing"; controls();
    if (agentChoice) {
      try {
        const args = read(), variant = comparison.active, transferred = comparison.takeCurrent(), signal = agentChoice.signal;
        const release = () => transferred.dispose(), dispose = () => { signal?.removeEventListener("abort", release); release(); };
        signal?.addEventListener("abort", release, { once: true });
        close({ args, variant, draft: transferred.session, preview: structuredClone(transferred.session.preview), dispose });
      } catch (error) { phase = "ready"; el("status").textContent = error.message; controls(); }
      return;
    }
    try { const result = comparison.publish(); close(); notifySuccess(`已新增 ${result.trackIds.length} 条伴奏轨 · ${result.notes} 个音符`); if (result.warnings.length) notifyInfo(result.warnings.join("；"), 7000); }
    catch (error) { phase = "ready"; try { comparison.assertCurrent(); } catch { invalidate(true); } el("status").textContent = error.message; controls(); }
  };
  el("close").onclick = el("cancel").onclick = () => close(); dialog.addEventListener("cancel", event => { event.preventDefault(); close(); });
  dialog.addEventListener("keydown", event => {
    event.stopPropagation();
    if (event.key === "Escape") { event.preventDefault(); close(); }
  });
  store.subscribe(() => {
    if (dialog.open && agentChoice && phase !== "publishing") {
      try { agentChoice.assertCurrent(); } catch (error) { close(); notifyInfo(error.message); return; }
    }
    if (dialog.open && phase !== "publishing" && store.project !== project) close();
    else if (dialog.open) {
      if (phase !== "publishing") try { comparison.assertCurrent(); } catch (error) { invalidate(true); el("status").textContent = error.message; }
      controls();
    }
  });
  const api = { open({ fileId, chordTrack = false, sectionId } = {}) {
    if (dialog.open) throw new Error("请先完成或关闭当前伴奏草稿");
    comparison.reset(); invalidate(true); project = store.project; chordTarget = captureChordTrackTarget(store);
    const files = store.project.files.filter(file => file.musicAnalysis?.chords?.length);
    el("file").innerHTML = files.map(file => `<option value="${escapeHtml(file.id)}">${escapeHtml(file.name)}</option>`).join("");
    if (fileId && files.some(file => file.id === fileId)) el("file").value = fileId;
    el("mode").value = chordTrack ? "chord-track" : files.length && fileId ? "analysis" : "manual"; clips();
    el("start").value = String(chordTrack ? store.project.chordTrack?.events[0]?.startBeat || 0 : fileId ? 0 : Math.max(0, engine.getPlayheadBeat()));
    el("scope").value = "all";
    sectionSignature = null;
    el("section").innerHTML = '<option value="">选择段落</option>' + (store.project.songSections?.events || []).map(s => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)} · ${s.startBeat}–${s.startBeat + s.durationBeats} 拍</option>`).join("");
    el("scope").querySelector('[value="section"]').disabled = !(store.project.songSections?.events.length);
    const events = store.project.chordTrack?.events || [], first = events[0]?.startBeat || 0, end = events.length ? events.at(-1).startBeat + events.at(-1).durationBeats : first + 16;
    el("range-start").value = String(first); el("range-end").value = String(Math.min(end, first + 16));
    const selected = store.findClip(store.project.selectedClipId)?.clip;
    if (!chordTrack && selected?.fileId === el("file").value) { el("clip").value = selected.id; el("start").value = String(selected.startBeat); }
    defaultAnchor = Number(el("start").value);
    if (!el("chords").children.length) for (const [root, quality] of [["C", "major"], ["A", "minor"], ["F", "major"], ["G", "major"]]) appendChord(root, quality);
    engine.pause(); mode(); controls(); dialog.showModal();
    if (sectionId !== undefined) {
      el("mode").value = "chord-track"; el("scope").value = "section"; el("section").value = sectionId; captureSection(); mode(); controls();
      try { const section = resolveSongSection(store, sectionId); el("start").value = String(section.startBeat); defaultAnchor = section.startBeat; }
      catch (error) { el("status").textContent = error.message; }
    }
  }, chooseForAgent(args, { signal } = {}) {
    if (signal?.aborted) return Promise.resolve(null);
    const prepared = prepareAccompanimentDraft(store, args), currentProject = store.project, revision = store.getRevision(), json = JSON.stringify(store.project);
    const assertCurrent = () => {
      prepared.assertCurrent();
      if (signal?.aborted || store.project !== currentProject || store.getRevision() !== revision || JSON.stringify(store.project) !== json) throw new Error("工程已变化，请重新确认助手计划");
    };
    api.open({ fileId: args.fileId, chordTrack: args.mode === "chord-track", sectionId: args.sourceSectionId });
    return new Promise(resolve => {
      agentChoice = { args: structuredClone(args), resolve, signal, assertCurrent, cancel: () => close() };
      dialog.querySelector("h2").textContent = "伴奏试听对比";
      el("mode").value = args.mode; previousMode = null; mode();
      el("scope").value = args.sourceSectionId ? "section" : args.sourceRange ? "range" : "all";
      if (args.sourceSectionId) { el("section").value = args.sourceSectionId; captureSection(); }
      if (args.sourceRange) { el("range-start").value = String(args.sourceRange.startBeat); el("range-end").value = String(args.sourceRange.endBeat); }
      if (args.fileId) { el("file").value = args.fileId; clips(); el("clip").value = args.clipId || ""; }
      if (args.mode === "manual") { el("chords").replaceChildren(); for (const c of args.chords) appendChord(c.root, c.quality, c.durationBeats); }
      el("start").value = String(prepared.preview.startBeat); el("length").value = String(args.durationBeats ?? 16);
      restoreFlavor({ style: args.style || "arpeggio", instrument: args.instrument || "piano", velocity: String(args.velocity ?? 0.72), pattern: args.drumPattern || "eighth", density: args.drumDensity || "normal", parts: args.parts || (args.mode === "rhythm" ? ["drums"] : ["chords", "bass"]) });
      rangeControls(); comparison.setSettings(flavor()); controls();
      signal?.addEventListener("abort", agentChoice.cancel, { once: true });
      if (signal?.aborted) close();
    });
  } };
  instances.set(store, api); return api;
}
