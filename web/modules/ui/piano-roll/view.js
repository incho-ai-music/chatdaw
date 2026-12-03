import { listInstrumentPlugins } from "../../plugins/catalog.js";
import { getMidiControllerLanes, getMidiEditorNotes, getMidiEditorPitchRange, getMidiLaneSpec, getMidiPitchVelocityColor, getMidiVelocityColor } from "../../midi/editor-model.js";
import { getMidiRegionContent, normalizeMidiRegions } from "../../midi/regions.js";
import { colorForId } from "../waveform.js";
import { escapeHtml } from "../dom.js";

export function createPianoRollView({ store, engine, panel: pianoRollPanel }) {
  const pianoViewportState = new Map();
  let pianoFollowSuppressedUntil = 0;
  let pianoAutoScrolling = false;
  let followTimer = 0;

  function midiNoteColor(note, mode, trackId) {
    if (mode === "channel") return ["#4d8ecf", "#2a9d8f", "#c9a227", "#e76f3c", "#9b6bce", "#3faf6c"][Math.max(0, Math.min(15, Number(note.channel) || 0)) % 6];
    if (mode === "velocity") return getMidiVelocityColor(note.velocity);
    if (mode === "pitch") return getMidiPitchVelocityColor(note.pitch, note.velocity);
    return colorForId(trackId);
  }

  function pitchName(pitch) {
    const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
    return `${names[pitch % 12]}${Math.floor(pitch / 12) - 1}`;
  }

  function renderPianoRoll(track) {
    const previousGrid = pianoRollPanel.querySelector(".piano-roll-grid");
    const previousTrackId = pianoRollPanel.dataset.trackId;
    if (previousGrid && previousTrackId) {
      pianoViewportState.set(previousTrackId, { left: previousGrid.scrollLeft, top: previousGrid.scrollTop });
    }
    const advancedOpen = Boolean(pianoRollPanel.querySelector(".piano-advanced-tools")?.open);
    if (!track || track.kind !== "midi") {
      pianoRollPanel.hidden = true;
      pianoRollPanel.innerHTML = "";
      pianoRollPanel.dataset.trackId = "";
      return;
    }
    pianoRollPanel.hidden = false;
    pianoRollPanel.dataset.trackId = track.id;
    const regions = normalizeMidiRegions(track);
    const selectedRegion = regions.find((region) => region.id === track.selectedMidiRegionId) || regions[0] || null;
    if (selectedRegion && track.selectedMidiRegionId !== selectedRegion.id) track.selectedMidiRegionId = selectedRegion.id;
    const regionContent = selectedRegion ? getMidiRegionContent(track, selectedRegion.id) : { notes: track.midiNotes || [], events: track.midiEvents || [] };
    const selectedTakeId = track.selectedTakeId || "";
    const takes = track.takes || [];
    const notes = getMidiEditorNotes(track);
    const selectedTake = takes.find((take) => take.id === selectedTakeId);
    const instrument = track.instrumentConfig || { type: "builtin-synth", waveform: "triangle" };
    const auInstruments = listInstrumentPlugins().filter((item) => item.provider === "native:au" && item.audioReady !== false);
    const selectedIds = new Set(track.selectedMidiNoteIds || []);
    const selectedNotes = notes.filter((note) => selectedIds.has(note.id));
    const { minPitch, maxPitch } = getMidiEditorPitchRange(notes);
    const pitches = Array.from({ length: maxPitch - minPitch + 1 }, (_, index) => maxPitch - index);
    const regionEndBeat = selectedRegion ? selectedRegion.startBeat + selectedRegion.durationBeats : 0;
    const beats = Math.max(16, Math.ceil(Math.max(regionEndBeat, Number(store.project.timelineBeats) || 0, ...notes.map((note) => note.startBeat + note.durationBeats)) / 4) * 4);
    const view = track.midiEditorView || (track.midiEditorView = { beatWidth: 48, rowHeight: 20, colorMode: "pitch" });
    const beatWidth = Math.max(12, Math.min(240, Number(view.beatWidth) || 48));
    const rowHeight = Math.max(12, Math.min(36, Number(view.rowHeight) || 20));
    const colorMode = ["pitch", "track", "velocity", "channel"].includes(view.colorMode) ? view.colorMode : "pitch";
    const keyWidth = 46;
    const rulerHeight = 0;
    const firstSelected = selectedNotes[0] || null;
    const lane = pianoRollPanel.dataset.midiLane || "velocity";
    const laneSpec = getMidiLaneSpec(lane);
    const controllerLanes = getMidiControllerLanes(regionContent.events);
    const laneEvents = laneSpec ? regionContent.events.filter((event) => event.type === laneSpec.type && (laneSpec.type !== "cc" || event.controller === laneSpec.controller)) : [];
    const midiChannel = Math.max(0, Math.min(15, Math.round(Number(track.midiChannel) || 0)));
    const midiProgram = track.midiProgram !== null && track.midiProgram !== "" && Number.isFinite(Number(track.midiProgram)) ? Math.max(0, Math.min(127, Math.round(Number(track.midiProgram)))) : null;
    const midiBankMsb = track.midiBankMsb !== null && track.midiBankMsb !== "" && Number.isFinite(Number(track.midiBankMsb)) ? Math.max(0, Math.min(127, Math.round(Number(track.midiBankMsb)))) : null;
    const midiBankLsb = track.midiBankLsb !== null && track.midiBankLsb !== "" && Number.isFinite(Number(track.midiBankLsb)) ? Math.max(0, Math.min(127, Math.round(Number(track.midiBankLsb)))) : null;
    const quantizeDivision = Number(store.project.gridDivision) || 0.25;
    const velocityMode = pianoRollPanel.dataset.velocityMode || "fixed";
    const editScope = pianoRollPanel.dataset.midiEditScope || "visible";
    pianoRollPanel.innerHTML = `
      <div class="piano-roll-head">
        <div class="piano-roll-title">
          <strong>钢琴卷帘</strong>
          <span>${selectedRegion ? escapeHtml(selectedRegion.name) + " · " : ""}${notes.length} 个音符 · 已选 ${selectedNotes.length} 个</span>
        </div>
        <div class="piano-view-controls piano-zoom-controls" aria-label="钢琴卷帘视图">
          <button type="button" data-midi-zoom-x="-1" title="水平缩小 Command+-">−</button>
          <button type="button" data-midi-zoom-x="1" title="水平放大 Command++">＋</button>
          <button type="button" data-midi-fit title="缩放至所选音符 Z">适合</button>
          <button type="button" data-midi-zoom-y="-1" title="垂直缩小 Option+Command+-">↕−</button>
          <button type="button" data-midi-zoom-y="1" title="垂直放大 Option+Command++">↕＋</button>
          <select data-midi-color-mode aria-label="音符颜色模式" title="音符颜色模式">
            <option value="pitch" ${colorMode === "pitch" ? "selected" : ""}>音高彩色</option>
            <option value="track" ${colorMode === "track" ? "selected" : ""}>音轨颜色</option>
            <option value="velocity" ${colorMode === "velocity" ? "selected" : ""}>力度颜色</option>
            <option value="channel" ${colorMode === "channel" ? "selected" : ""}>Channel 颜色</option>
          </select>
        </div>
      </div>
      <div class="piano-roll-tools" aria-label="MIDI 编辑工具">
        <label class="piano-take">Take
          <select data-midi-take aria-label="选择 MIDI Take">
            <option value="" ${selectedTakeId ? "" : "selected"}>全部音符</option>
            ${takes.map((take) => `<option value="${escapeHtml(take.id)}" ${take.id === selectedTakeId ? "selected" : ""}>${escapeHtml(take.name)}${take.hidden ? " · 已隐藏" : ""}${take.active ? " · 录制中" : ""}</option>`).join("")}
          </select>
        </label>
        ${selectedTake ? `<label class="piano-take">名称<input class="piano-take-name" data-midi-take-name value="${escapeHtml(selectedTake.name)}" aria-label="Take 名称" /></label>` : ""}
        <label class="piano-take">播放
          <select data-midi-take-mode aria-label="MIDI Take 播放模式">
            <option value="merge" ${track.takeMode === "merge" ? "selected" : ""}>合并</option>
            <option value="replace" ${track.takeMode === "replace" ? "selected" : ""}>替换</option>
            <option value="loop" ${track.takeMode === "loop" ? "selected" : ""}>循环</option>
          </select>
        </label>
        <button type="button" data-midi-merge-takes ${takes.length < 2 ? "disabled" : ""}>合并 Take</button>
        <label class="piano-instrument">音源
          <select data-midi-instrument aria-label="MIDI 音源">
            <option value="piano" ${instrument.type === "builtin-piano" ? "selected" : ""}>内置钢琴 · Salamander</option>
            <option value="drums" ${instrument.type === "builtin-drums" ? "selected" : ""} title="GM 36 底鼓 / 38 军鼓 / 42 闭合踩镲">内置电子鼓</option>
            ${[
              ["triangle", "内置合成器 · 三角波"],
              ["sine", "内置合成器 · 正弦波"],
              ["square", "内置合成器 · 方波"],
              ["sawtooth", "内置合成器 · 锯齿波"],
              ["external-midi", "外部 MIDI 音源"],
            ].map(([value, label]) => `<option value="${value}" ${((instrument.type === "external-midi" && value === "external-midi") || (instrument.type === "builtin-synth" && instrument.waveform === value)) ? "selected" : ""}>${label}</option>`).join("")}
            ${auInstruments.length ? `<optgroup label="本机 AU 音源">${auInstruments.map((item) => `<option value="${escapeHtml(item.id)}" ${instrument.type === "native-au-instrument" && instrument.pluginId === item.id ? "selected" : ""}>${escapeHtml(item.name)}</option>`).join("")}</optgroup>` : ""}
          </select>
          ${instrument.type === "external-midi" ? `<span class="midi-external-status">${instrument.outputName ? `输出：${escapeHtml(instrument.outputName)}` : "请在顶部选择 MIDI 输出"}</span>` : ""}
          ${instrument.type === "native-au-instrument" ? `<span class="midi-external-status">离线音源 · 首次播放需渲染</span>${instrument.guiAvailable ? `<button type="button" data-midi-open-instrument title="打开 AU 音源原生界面">打开界面</button>` : ""}` : ""}
        </label>
      </div>
      <div class="piano-roll-tools piano-midi-edit-tools" aria-label="MIDI 移调与力度">
        <label class="piano-take">目标<select data-midi-edit-scope aria-label="移调与力度范围" title="移调与力度的目标音符">
          <option value="visible" ${editScope === "visible" ? "selected" : ""}>${selectedNotes.length ? `所选 ${selectedNotes.length} 个音符` : `当前区域 ${notes.length} 个音符`}</option>
          <option value="track" ${editScope === "track" ? "selected" : ""}>整条音轨</option>
        </select></label>
        <label class="piano-take">移调
          <input type="number" data-midi-transpose value="0" min="-48" max="48" step="1" aria-label="MIDI 移调半音数" />
        </label>
        <button type="button" data-midi-apply-transpose>应用</button>
        <label class="piano-take piano-velocity-control">力度
          <select data-midi-velocity-mode aria-label="力度修改方式"><option value="fixed" ${velocityMode === "fixed" ? "selected" : ""}>固定值</option><option value="scale" ${velocityMode === "scale" ? "selected" : ""}>按比例</option></select>
          ${velocityMode === "scale" ? `<input type="number" data-midi-velocity-scale min="1" max="400" step="1" value="${escapeHtml(pianoRollPanel.dataset.velocityScale || "50")}" aria-label="力度比例百分比" />%` : `<input type="range" data-midi-velocity min="0.02" max="1" step="0.01" value="0.85" aria-label="MIDI 力度" style="--range-pct:84.7%" /><output class="piano-velocity-readout" data-midi-velocity-readout>108</output>`}
        </label>
        <button type="button" data-midi-apply-velocity>应用</button>
        <button type="button" data-midi-clear title="删除本轨所有 Region 和 Take 中的音符">清空整轨</button>
      </div>
      <details class="piano-advanced-tools" ${advancedOpen ? "open" : ""}><summary>音色与量化设置</summary>
        <div class="midi-voice-controls" aria-label="MIDI 音色设置">
          <label>Channel<select data-midi-channel aria-label="MIDI Channel">${Array.from({ length: 16 }, (_, index) => `<option value="${index + 1}" ${index === midiChannel ? "selected" : ""}>${index + 1}</option>`).join("")}</select></label>
          <label>Program<input type="number" data-midi-program min="1" max="128" step="1" value="${midiProgram === null ? "" : midiProgram + 1}" placeholder="--" aria-label="MIDI Program" /></label>
          <label>Bank MSB<input type="number" data-midi-bank-msb min="0" max="127" step="1" value="${midiBankMsb === null ? "" : midiBankMsb}" placeholder="--" aria-label="MIDI Bank MSB" /></label>
          <label>Bank LSB<input type="number" data-midi-bank-lsb min="0" max="127" step="1" value="${midiBankLsb === null ? "" : midiBankLsb}" placeholder="--" aria-label="MIDI Bank LSB" /></label>
        </div>
        <div class="midi-quantize-controls" aria-label="MIDI 量化设置">
          <label>量化网格<select data-midi-quantize-division aria-label="量化网格">
            <option value="1" ${quantizeDivision === 1 ? "selected" : ""}>1 拍</option>
            <option value="0.5" ${quantizeDivision === 0.5 ? "selected" : ""}>1/2 拍</option>
            <option value="0.25" ${quantizeDivision === 0.25 ? "selected" : ""}>1/4 拍</option>
            <option value="0.125" ${quantizeDivision === 0.125 ? "selected" : ""}>1/8 拍</option>
            <option value="0.0625" ${quantizeDivision === 0.0625 ? "selected" : ""}>1/16 拍</option>
            <option value="0.03125" ${quantizeDivision === 0.03125 ? "selected" : ""}>1/32 拍</option>
          </select></label>
          <label>强度<input type="range" data-midi-quantize-strength min="0" max="1" step="0.01" value="1" aria-label="量化强度" /><output data-midi-quantize-strength-output>100%</output></label>
          <button type="button" data-midi-quantize>量化</button>
        </div>
      </details>
      ${firstSelected ? `<div class="piano-note-inspector" aria-label="所选 MIDI 音符属性">
        <strong>${selectedNotes.length > 1 ? `${selectedNotes.length} 个音符` : pitchName(firstSelected.pitch)}</strong>
        <label>位置 <input type="number" data-midi-note-start min="0" step="${store.project.gridDivision || 0.25}" value="${Number(firstSelected.startBeat.toFixed(4))}" /></label>
        <label>时值 <input type="number" data-midi-note-duration min="0.0625" step="${store.project.gridDivision || 0.25}" value="${Number(firstSelected.durationBeats.toFixed(4))}" /></label>
        <label>力度 <input type="number" data-midi-note-velocity min="1" max="127" step="1" value="${Math.round(firstSelected.velocity * 127)}" /></label>
        <button type="button" data-midi-delete-selected>删除所选</button>
      </div>` : ""}
      ${notes.length ? "" : `<div class="piano-roll-empty" role="status">
        <strong>当前 MIDI 音轨没有可编辑音符</strong>
        <span>请从「工程 → 导入 MIDI」重新解析文件；播放请使用顶部的 ▶ 或空格键。</span>
      </div>`}
      <div class="piano-roll-ruler-shell">
          <div class="piano-time-ruler piano-roll-ruler-track" data-midi-ruler title="单击或拖动定位播放头" style="left:0;width:${keyWidth + beats * beatWidth}px;height:24px">${Array.from({ length: Math.ceil(beats) + 1 }, (_, beat) => `<span class="${beat % 4 === 0 ? "bar" : "beat"}" style="left:${keyWidth + beat * beatWidth}px">${beat % 4 === 0 ? Math.floor(beat / 4) + 1 : ""}</span>`).join("")}<div class="piano-ruler-playhead" data-midi-ruler-playhead></div></div>
        <div class="piano-ruler-key-cover" style="width:${keyWidth}px"></div>
      </div>
      <div class="piano-roll-grid" tabindex="0" aria-label="MIDI 钢琴卷帘编辑区">
        <div class="piano-roll-surface" data-midi-grid data-min-pitch="${minPitch}" data-max-pitch="${maxPitch}" data-beats="${beats}" data-beat-width="${beatWidth}" data-row-height="${rowHeight}" data-key-width="${keyWidth}" data-ruler-height="${rulerHeight}" style="width:${keyWidth + beats * beatWidth}px;height:${rulerHeight + pitches.length * rowHeight}px">
          <div class="piano-grid-lines" style="left:${keyWidth}px;top:${rulerHeight}px;width:${beats * beatWidth}px;--piano-beat-px:${beatWidth}px;--piano-bar-px:${beatWidth * (Number(store.project.timeSignature?.[0]) || 4)}px"></div>
          ${pitches.map((pitch, index) => `<div class="piano-row${[1,3,6,8,10].includes(pitch % 12) ? " black" : ""}" style="top:${rulerHeight + index * rowHeight}px;height:${rowHeight}px"><span class="piano-key" data-midi-key-pitch="${pitch}" style="width:${keyWidth}px;line-height:${rowHeight}px">${pitchName(pitch)}</span></div>`).join("")}
          ${notes.map((note) => `<button type="button" class="piano-note${selectedIds.has(note.id) ? " selected" : ""}" data-midi-note-id="${escapeHtml(note.id)}" data-midi-note-start="${note.startBeat}" data-midi-note-end="${note.startBeat + note.durationBeats}" data-midi-note-pitch="${note.pitch}" aria-label="${pitchName(note.pitch)}，${note.startBeat} 拍，时值 ${note.durationBeats} 拍，力度 ${Math.round(note.velocity * 127)}" style="left:${keyWidth + note.startBeat * beatWidth}px;top:${rulerHeight + (maxPitch - note.pitch) * rowHeight + 2}px;width:${Math.max(8, note.durationBeats * beatWidth)}px;height:${rowHeight - 4}px;--midi-note-color:${midiNoteColor(note, colorMode, track.id)};--note-velocity:${note.velocity}"><span class="piano-note-resize" data-midi-note-resize></span></button>`).join("")}
          <div class="piano-playhead" data-midi-playhead aria-hidden="true" style="left:${keyWidth}px"></div>
          <div class="piano-marquee" data-midi-marquee hidden></div>
        </div>
      </div>
      <div class="midi-lane-head"><select data-midi-lane aria-label="MIDI 控制通道"><option value="velocity" ${lane === "velocity" ? "selected" : ""}>Velocity</option>${controllerLanes.map((item) => `<option value="${item.value}" ${lane === item.value ? "selected" : ""}>${item.label}</option>`).join("")}<option value="pitch-bend" ${lane === "pitch-bend" ? "selected" : ""}>Pitch Bend</option><option value="channel-pressure" ${lane === "channel-pressure" ? "selected" : ""}>Aftertouch</option></select><span>${laneSpec ? "双击新增控制点 · 拖动修改时间和值 · 右键删除" : "拖动柱形调整选中音符力度"}</span></div>
      <div class="midi-lane-viewport"><div class="midi-velocity-lane" data-midi-event-lane data-lane="${lane}" data-beat-width="${beatWidth}" data-key-width="${keyWidth}" data-min="${laneSpec?.min ?? 0}" data-max="${laneSpec?.max ?? 127}" style="width:${keyWidth + beats * beatWidth}px;height:72px;padding-left:${keyWidth}px">
        ${lane === "velocity" ? notes.map((note) => `<button type="button" class="midi-velocity-bar${selectedIds.has(note.id) ? " selected" : ""}" data-midi-velocity-id="${escapeHtml(note.id)}" title="Velocity ${Math.round(note.velocity * 127)}" style="left:${keyWidth + note.startBeat * beatWidth}px;height:${Math.max(3, note.velocity * 62)}px;--midi-velocity-color:${midiNoteColor(note, colorMode, track.id)}"></button>`).join("") : laneEvents.map((event) => {
          const ratio = (event.value - laneSpec.min) / (laneSpec.max - laneSpec.min);
          return `<button type="button" class="midi-event-point${track.selectedMidiEventId === event.id ? " selected" : ""}" data-midi-event-id="${escapeHtml(event.id)}" title="${laneSpec.label} ${event.value}" style="left:${keyWidth + event.beat * beatWidth}px;bottom:${4 + Math.max(0, Math.min(1, ratio)) * 58}px"></button>`;
        }).join("")}
        <div class="midi-lane-playhead" data-midi-lane-playhead aria-hidden="true" style="left:${keyWidth}px"></div>
      </div></div>
      ${takes.length ? `<div class="piano-take-list">${takes.map((take) => `<div class="piano-take-row"><button type="button" class="piano-take-chip${take.id === selectedTakeId ? " selected" : ""}${take.hidden ? " hidden" : ""}" data-midi-take-select="${escapeHtml(take.id)}">${escapeHtml(take.name)}</button><button type="button" class="piano-take-action${take.muted ? " muted" : ""}" data-midi-take-mute="${escapeHtml(take.id)}">${take.muted ? "取消静音" : "静音"}</button><button type="button" class="piano-take-action" data-midi-take-hide="${escapeHtml(take.id)}">${take.hidden ? "恢复" : "隐藏"}</button><button type="button" class="piano-take-action danger" data-midi-take-delete="${escapeHtml(take.id)}">删除</button></div>`).join("")}</div>` : ""}
      <div class="piano-roll-foot">标尺单击/拖动定位 · 单击选择 · Command 多选 · 空白拖拽框选 · Option 拖动复制 · Delete 删除</div>
    `;
    const nextGrid = pianoRollPanel.querySelector(".piano-roll-grid");
    if (nextGrid) {
      const saved = pianoViewportState.get(track.id);
      if (saved) {
        nextGrid.scrollLeft = saved.left;
        nextGrid.scrollTop = saved.top;
      } else {
        const centerPitch = notes.length
          ? notes.map((note) => note.pitch).sort((a, b) => a - b)[Math.floor(notes.length / 2)]
          : 60;
        nextGrid.scrollTop = Math.max(0, rulerHeight + (maxPitch - centerPitch + 0.5) * rowHeight - nextGrid.clientHeight / 2);
        nextGrid.scrollLeft = Math.max(0, keyWidth + (selectedRegion?.startBeat || 0) * beatWidth - keyWidth);
      }
    }
    syncPianoLaneScroll();
    updatePianoPlayback(engine.getPlayheadBeat(), { follow: false });
  }

  function setPianoView(track, nextView, { anchorClientX = null, fit = false } = {}) {
    if (!track || track.kind !== "midi") return;
    const oldGrid = pianoRollPanel.querySelector(".piano-roll-grid");
    const oldSurface = pianoRollPanel.querySelector("[data-midi-grid]");
    const oldBeatWidth = Number(oldSurface?.dataset.beatWidth) || Number(track.midiEditorView?.beatWidth) || 48;
    const oldRowHeight = Number(oldSurface?.dataset.rowHeight) || Number(track.midiEditorView?.rowHeight) || 20;
    const rect = oldGrid?.getBoundingClientRect();
    const anchorOffset = Number.isFinite(anchorClientX) && rect ? anchorClientX - rect.left : (oldGrid?.clientWidth || 0) / 2;
    const anchorBeat = oldGrid ? Math.max(0, (oldGrid.scrollLeft + anchorOffset - 46) / oldBeatWidth) : 0;
    const pitchAtCenter = oldGrid && oldSurface
      ? Number(oldSurface.dataset.maxPitch) - (oldGrid.scrollTop + oldGrid.clientHeight / 2) / oldRowHeight
      : 60;
    const updatedView = {
      beatWidth: Math.max(12, Math.min(240, Number(nextView.beatWidth) || oldBeatWidth)),
      rowHeight: Math.max(12, Math.min(36, Number(nextView.rowHeight) || oldRowHeight)),
      colorMode: ["pitch", "track", "velocity", "channel"].includes(nextView.colorMode) ? nextView.colorMode : track.midiEditorView?.colorMode || "pitch",
    };
    let fitTarget = null;
    if (fit) {
      const notes = getMidiEditorNotes(track);
      const selected = notes.filter((note) => (track.selectedMidiNoteIds || []).includes(note.id));
      const target = selected.length ? selected : notes;
      if (target.length) {
        const start = Math.min(...target.map((note) => note.startBeat));
        const end = Math.max(...target.map((note) => note.startBeat + note.durationBeats));
        const low = Math.min(...target.map((note) => note.pitch));
        const high = Math.max(...target.map((note) => note.pitch));
        const usableWidth = Math.max(120, (oldGrid?.clientWidth || 720) - 70);
        const usableHeight = Math.max(80, (oldGrid?.clientHeight || 390) - 36);
        updatedView.beatWidth = Math.max(12, Math.min(240, usableWidth / Math.max(2, end - start + 1)));
        updatedView.rowHeight = Math.max(12, Math.min(36, usableHeight / Math.max(8, high - low + 5)));
        fitTarget = { start, high };
      }
    }
    track.midiEditorView = updatedView;
    renderPianoRoll(track);
    const grid = pianoRollPanel.querySelector(".piano-roll-grid");
    const surface = pianoRollPanel.querySelector("[data-midi-grid]");
    if (!grid || !surface) return;
    if (fitTarget) {
      grid.scrollLeft = Math.max(0, fitTarget.start * updatedView.beatWidth - 24);
      grid.scrollTop = Math.max(0, (Number(surface.dataset.maxPitch) - fitTarget.high - 2) * updatedView.rowHeight);
    } else if (fit) {
      grid.scrollLeft = 0;
    } else {
      grid.scrollLeft = Math.max(0, 46 + anchorBeat * updatedView.beatWidth - anchorOffset);
      grid.scrollTop = Math.max(0, (Number(surface.dataset.maxPitch) - pitchAtCenter) * updatedView.rowHeight - grid.clientHeight / 2);
    }
    store.schedulePersist?.();
  }

  function zoomPianoRoll(track, axis, direction, clientX = null) {
    const view = track.midiEditorView || { beatWidth: 48, rowHeight: 20, colorMode: "pitch" };
    const factor = direction > 0 ? 1.18 : 1 / 1.18;
    setPianoView(track, {
      ...view,
      beatWidth: axis === "x" ? view.beatWidth * factor : view.beatWidth,
      rowHeight: axis === "y" ? view.rowHeight * factor : view.rowHeight,
    }, { anchorClientX: clientX });
  }

  function syncPianoLaneScroll() {
    const grid = pianoRollPanel.querySelector(".piano-roll-grid");
    const lane = pianoRollPanel.querySelector("[data-midi-event-lane]");
    const ruler = pianoRollPanel.querySelector("[data-midi-ruler]");
    if (grid && lane) lane.style.transform = `translateX(${-grid.scrollLeft}px)`;
    if (grid && ruler) ruler.style.transform = `translateX(${-grid.scrollLeft}px)`;
  }

  function updatePianoPlayback(beat, { follow = true } = {}) {
    const surface = pianoRollPanel.querySelector("[data-midi-grid]");
    const grid = pianoRollPanel.querySelector(".piano-roll-grid");
    if (!surface || !grid) return;
    const keyWidth = Number(surface.dataset.keyWidth) || 46;
    const beatWidth = Number(surface.dataset.beatWidth) || 48;
    const x = keyWidth + Math.max(0, Number(beat) || 0) * beatWidth;
    const rulerLine = pianoRollPanel.querySelector("[data-midi-ruler-playhead]");
    if (rulerLine) rulerLine.style.left = `${x}px`;
    const line = surface.querySelector("[data-midi-playhead]");
    const laneLine = pianoRollPanel.querySelector("[data-midi-lane-playhead]");
    if (line) line.style.left = `${x}px`;
    if (laneLine) laneLine.style.left = `${x}px`;

    const activePitches = new Set();
    const isPlaying = engine.playing;
    surface.querySelectorAll("[data-midi-note-id]").forEach((note) => {
      const active = isPlaying && beat >= Number(note.dataset.midiNoteStart) && beat < Number(note.dataset.midiNoteEnd);
      note.classList.toggle("playing", active);
      if (active) activePitches.add(Number(note.dataset.midiNotePitch));
    });
    surface.querySelectorAll("[data-midi-key-pitch]").forEach((key) => {
      key.classList.toggle("playing", activePitches.has(Number(key.dataset.midiKeyPitch)));
    });

    if (!follow || !isPlaying || Date.now() < pianoFollowSuppressedUntil || !grid.clientWidth) return;
    const left = grid.scrollLeft;
    const right = left + grid.clientWidth;
    if (x < left + grid.clientWidth * 0.12 || x > right - grid.clientWidth * 0.16) {
      pianoAutoScrolling = true;
      grid.scrollLeft = Math.max(0, x - grid.clientWidth * 0.25);
      syncPianoLaneScroll();
      clearTimeout(followTimer);
      followTimer = window.setTimeout(() => { pianoAutoScrolling = false; }, 80);
    }
  }


  return {
    render: renderPianoRoll,
    setView: setPianoView,
    zoom: zoomPianoRoll,
    updatePlayback: updatePianoPlayback,
    onScroll() {
      syncPianoLaneScroll();
      if (!pianoAutoScrolling && engine.playing) pianoFollowSuppressedUntil = Date.now() + 2400;
    },
    dispose() {
      clearTimeout(followTimer);
      pianoViewportState.clear();
    },
  };
}
