import { colorForId, drawWaveform, getPeaks } from "./waveform.js";
import { notifyError, notifyInfo, notifySuccess } from "./notify.js";
import { importMidiFile, isMidiFile } from "../editing/midi-import.js";
import { initAccompaniment } from "./accompaniment.js";
import { initAnalysisChordTrack } from "./analysis-chord-track.js";
import { withDiagnostic } from "../application/diagnostics.js";

export function initFilePanel(store, engine) {
  const panel = document.getElementById("panel-files");
  const list = document.getElementById("file-list");
  const input = document.getElementById("input-import");
  const accompaniment = initAccompaniment(store, engine);
  const analysisChordImport = initAnalysisChordTrack(store, engine);
  const relinkInput = document.createElement("input");
  relinkInput.type = "file";
  relinkInput.accept = "audio/*,.wav,.mp3,.m4a,.aif,.aiff,.flac,.ogg,.aac";
  relinkInput.hidden = true;
  relinkInput.dataset.audioRelink = "";
  panel.appendChild(relinkInput);
  let relinkFileId = null;
  const relinkingIds = new Set();
  let token = 0;
  let lastMissingSignature = "";
  const analysisControllers = new Map();
  const editingAnalysisFileIds = new Set();
  const expandedAnalysisFileIds = new Set();

  async function render() {
    const my = ++token;
    list.innerHTML = "";
    const missingFiles = store.getResourceDiagnostics?.().missingFiles || [];
    const missingIds = new Set(missingFiles.map((file) => file.id));
    const missingSignature = missingFiles.map((file) => file.id).join(",");
    if (missingSignature && missingSignature !== lastMissingSignature) {
      notifyError(`检测到缺失音频素材：${missingFiles.map((file) => file.name).join("、")}。重新关联后可恢复播放和导出`);
    }
    lastMissingSignature = missingSignature;
    const knownIds = new Set(store.project.files.map(file => file.id));
    const visibleFiles = [...store.project.files, ...missingFiles.filter(file => !knownIds.has(file.id))];
    for (const f of visibleFiles) {
      if (my !== token) return;
      const missing = missingIds.has(f.id) || f.resourceStatus === "missing";
      const midi = isMidiFile(f);
      const li = document.createElement("li");
      li.className = missing ? "missing-resource" : midi ? "midi-resource" : "";
      li.draggable = true;
      li.dataset.fileId = f.id;
      const sunoLyrics = typeof (f.generationLyrics ?? f.sunoLyrics) === "string" ? (f.generationLyrics ?? f.sunoLyrics).trim() : "";
      const mediaMeta = midi ? "MIDI 文件" : Number(f.durationSec) > 0 ? `${Number(f.durationSec).toFixed(1)}s` : "音频素材";
      const analysis = f.musicAnalysis;
      const analyzing = analysisControllers.has(f.id);
      const editingAnalysis = editingAnalysisFileIds.has(f.id);
      li.innerHTML = `
        <div>
          <div class="name">${escapeHtml(f.name)}</div>
          <div class="meta">${mediaMeta}${missing ? " · 素材缺失" : ""}</div>
          ${missing ? '<div class="resource-warning">素材数据不在本机存储中</div>' : midi ? '<div class="resource-warning">请使用 MIDI 导入入口解析为 MIDI 音轨</div>' : '<canvas class="mini-wave"></canvas>'}
          ${sunoLyrics ? `<details class="file-lyrics"><summary>查看歌词</summary><pre>${escapeHtml(sunoLyrics)}</pre></details>` : ""}
        </div>
        <div class="row-actions">
          ${missing ? `<button type="button" data-act="relink" ${relinkingIds.has(f.id) ? "disabled" : ""}>${relinkingIds.has(f.id) ? "关联中" : "重新关联"}</button>` : ""}
          ${missing ? "" : `<button type="button" data-act="preview" ${midi ? "disabled" : ""}>试听</button>
          <button type="button" data-act="add" ${midi ? "disabled" : ""}>上轨</button>
          <button type="button" data-act="analyze" ${midi ? "disabled" : ""}>${analyzing ? "取消分析" : analysis ? "重分析" : "分析"}</button>`}
          ${analysis?.summary?.chordCount ? '<button type="button" data-act="chord-midi">和弦 MIDI</button><button type="button" data-act="accompaniment">伴奏</button>' : ""}
          ${analysis?.chords?.length ? '<button type="button" data-act="chord-track">和弦轨</button>' : ""}
          ${knownIds.has(f.id) ? '<button type="button" data-act="del">删</button>' : ""}
        </div>
        ${analysis ? renderMusicAnalysis(analysis, { editing: editingAnalysis, expanded: expandedAnalysisFileIds.has(f.id) }) : ""}
      `;
      li.addEventListener("dragstart", (e) => {
        if (missing || midi) {
          e.preventDefault();
          return;
        }
        e.dataTransfer.setData("text/file-id", f.id);
      });
      li.querySelector('[data-act="preview"]')?.addEventListener("click", () => preview(f));
      li.querySelector('[data-act="chord-track"]')?.addEventListener("click", () => { previewAudio?.pause(); analysisChordImport.open({ fileId: f.id }); });
      li.querySelector('[data-act="relink"]')?.addEventListener("click", () => {
        relinkFileId = f.id;
        relinkInput.value = "";
        relinkInput.click();
      });
      li.querySelector('[data-act="add"]')?.addEventListener("click", async () => {
        const { addClipToNewTrack } = await import("../editing/commands.js");
        addClipToNewTrack(store, engine, {
          fileId: f.id,
          startBeat: engine.getPlayheadBeat(),
        });
      });
      li.querySelector('[data-act="del"]')?.addEventListener("click", () => { analysisControllers.get(f.id)?.abort(); store.removeFile(f.id); });
      const analyzeButton = li.querySelector('[data-act="analyze"]');
      if (analyzeButton) {
        analyzeButton.onclick = async () => {
          if (analysisControllers.has(f.id)) { analysisControllers.get(f.id).abort(); return; }
          const controller = new AbortController();
          analysisControllers.set(f.id, controller);
          analyzeButton.textContent = "取消分析";
          try {
            const result = await engine.analyzeMusicFile(f.id, {
              signal: controller.signal,
              onProgress: ({ stage }) => {
                if (analyzeButton.isConnected) analyzeButton.title = stage;
              },
            });
            notifySuccess(`已完成本机音乐分析：${result.key.label} · ${result.tempo.bpm} BPM`);
          } catch (err) {
            if (err.name === "AbortError") notifyInfo("已取消音乐分析，原结果保持不变");
            else notifyError(`音乐分析失败：${err.message}`);
          } finally {
            if (analysisControllers.get(f.id) === controller) analysisControllers.delete(f.id);
            render();
          }
        };
      }
      const chordMidiButton = li.querySelector('[data-act="chord-midi"]');
      li.querySelector('[data-act="accompaniment"]')?.addEventListener("click", () => { previewAudio?.pause(); accompaniment.open({ fileId: f.id }); });
      if (chordMidiButton) {
        chordMidiButton.onclick = async () => {
          try {
            const { createChordMidiTrackFromAnalysis } = await import("../editing/commands.js");
            const result = createChordMidiTrackFromAnalysis(store, engine, { fileId: f.id });
            notifySuccess(`已生成可编辑和弦 MIDI：${result.chords} 段和弦、${result.notes} 个音符`);
          } catch (err) {
            notifyError(`生成和弦 MIDI 失败：${err.message}`);
          }
        };
      }
      const analysisEditorButton = li.querySelector('[data-act="toggle-analysis-editor"]');
      const analysisDetails = li.querySelector('.file-music-analysis');
      analysisDetails?.addEventListener("toggle", () => {
        if (!analysisDetails.isConnected) return;
        if (analysisDetails.open) expandedAnalysisFileIds.add(f.id);
        else expandedAnalysisFileIds.delete(f.id);
      });
      if (analysisEditorButton) {
        analysisEditorButton.onclick = () => {
          if (editingAnalysisFileIds.has(f.id)) editingAnalysisFileIds.delete(f.id);
          else editingAnalysisFileIds.add(f.id);
          render();
        };
      }
      const applyAnalysisBpmButton = li.querySelector('[data-act="apply-analysis-bpm"]');
      if (applyAnalysisBpmButton) {
        applyAnalysisBpmButton.onclick = async () => {
          try {
            const { applyMusicAnalysisBpm } = await import("../editing/commands.js");
            const result = applyMusicAnalysisBpm(store, engine, { fileId: f.id });
            notifySuccess(`工程起始速度已从 ${result.previousBpm.toFixed(1)} 调整为 ${result.bpm.toFixed(1)} BPM；音频不会被拉伸`);
          } catch (err) {
            notifyError(`应用分析速度失败：${err.message}`);
          }
        };
      }
      const saveAnalysisButton = li.querySelector('[data-act="save-analysis-editor"]');
      if (saveAnalysisButton) {
        saveAnalysisButton.onclick = async () => {
          const editor = li.querySelector("[data-analysis-editor]");
          if (!editor) return;
          try {
            const chords = [...editor.querySelectorAll("[data-analysis-chord]")].map((row) => ({
              startSec: originalAnalysisTime(row, "start"),
              endSec: originalAnalysisTime(row, "end"),
              root: row.querySelector('[data-field="root"]').value || null,
              quality: row.querySelector('[data-field="quality"]').value,
              confidence: row.dataset.confidence,
            }));
            const { updateMusicAnalysis } = await import("../editing/commands.js");
            const updated = updateMusicAnalysis(store, {
              fileId: f.id,
              keyTonic: editor.querySelector('[data-field="key-tonic"]').value,
              keyMode: editor.querySelector('[data-field="key-mode"]').value,
              tempoBpm: editor.querySelector('[data-field="tempo-bpm"]').value,
              chords,
            });
            editingAnalysisFileIds.delete(f.id);
            render();
            notifySuccess(`已保存分析修正：${updated.key.label} · ${updated.tempo.bpm.toFixed(1)} BPM`);
          } catch (err) {
            notifyError(`保存分析修正失败：${err.message}`);
          }
        };
      }
      list.appendChild(li);

      if (missing || midi) continue;
      const canvas = li.querySelector("canvas");
      const peaks = await getPeaks(engine, f.id, 120);
      if (my !== token) return;
      drawWaveform(canvas, peaks, {
        color: "rgba(232,228,220,0.85)",
        bg: colorForId(f.id),
      });
    }
  }

  let previewAudio = null;

  relinkInput.addEventListener("change", async () => {
    const blob = relinkInput.files?.[0];
    const fileId = relinkFileId;
    if (!blob || !fileId) return;
    relinkingIds.add(fileId);
    render();
    try {
      const { relinkAudioFile } = await import("../editing/commands.js");
      const result = await relinkAudioFile(store, engine, { fileId, blob, name: blob.name });
      previewAudio?.pause();
      previewAudio = null;
      notifySuccess(`已重新关联：${result.file.name}`);
      if (result.warnings.length) notifyInfo(result.warnings.join("；"), 7000);
    } catch (error) {
      notifyError(`素材关联失败：${error.message}`);
    } finally {
      relinkingIds.delete(fileId);
      relinkInput.value = "";
      relinkFileId = null;
      render();
    }
  });
  function preview(f) {
    if (previewAudio) {
      previewAudio.pause();
      previewAudio = null;
    }
    if (!f.objectUrl) return;
    previewAudio = new Audio(f.objectUrl);
    previewAudio.play();
  }

  input.addEventListener("change", async () => {
    try {
      const result = await importMediaFiles(store, input.files);
      notifyImportResult(result);
    } catch (err) {
      notifyError(`导入失败：${err.message}`);
    } finally {
      input.value = "";
    }
  });

  panel.addEventListener("dragenter", (e) => {
    if (!hasImportableFiles(e.dataTransfer)) return;
    e.preventDefault();
    panel.classList.add("drop-ready");
  });

  panel.addEventListener("dragover", (e) => {
    if (!hasImportableFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    panel.classList.add("drop-ready");
  });

  panel.addEventListener("dragleave", (e) => {
    if (panel.contains(e.relatedTarget)) return;
    panel.classList.remove("drop-ready");
  });

  panel.addEventListener("drop", async (e) => {
    if (!hasImportableFiles(e.dataTransfer)) return;
    e.preventDefault();
    panel.classList.remove("drop-ready");
    try {
      const result = await importMediaFiles(store, e.dataTransfer.files);
      notifyImportResult(result);
    } catch (err) {
      notifyError(`导入失败：${err.message}`);
    }
  });

  store.subscribe(render);
  render();
}

export function importAudioFiles(store, fileList) {
  return withDiagnostic("audio_import", () => importAudioBatch(store, fileList));
}

async function importAudioBatch(store, fileList) {
  const allFiles = Array.from(fileList || []);
  const files = allFiles.filter(isAudioFile);
  const skipped = allFiles.length - files.length;
  if (!files.length) {
    throw new Error("没有可识别的音频文件");
  }
  const imported = [];
  for (const file of files) {
    imported.push(
      await store.addFileFromBlob(file, {
        name: file.name,
        source: "本机导入",
      })
    );
  }
  return { imported, skipped };
}

export async function importMediaFiles(store, fileList) {
  const allFiles = Array.from(fileList || []);
  const midiFiles = allFiles.filter(isMidiFile);
  const audioFiles = allFiles.filter((file) => !isMidiFile(file));
  const audioResult = audioFiles.length ? await importAudioFiles(store, audioFiles) : { imported: [], skipped: 0 };
  const imported = audioResult.imported;
  const midiImported = [];
  for (const file of midiFiles) midiImported.push(await importMidiFile(store, file));
  return {
    imported,
    midiImported,
    skipped: audioResult.skipped,
  };
}

export function notifyImportResult({ imported = [], midiImported = [], skipped = 0 } = {}) {
  const count = imported.length;
  if (!count && !midiImported.length) {
    notifyError("没有可识别的音频或 MIDI 文件");
    return;
  }
  const extra = skipped ? `，已跳过 ${skipped} 个非音频文件` : "";
  const audioMessage = count ? `已导入 ${count} 个音频文件` : "";
  const midiMessage = midiImported.length ? `${audioMessage ? "；" : ""}已导入 ${midiImported.length} 个 MIDI 文件` : "";
  notifySuccess(`${audioMessage}${midiMessage}${extra}`);
}

export function hasImportableFiles(dataTransfer) {
  if (!dataTransfer) return false;
  if (Array.from(dataTransfer.types || []).includes("Files")) {
    const items = Array.from(dataTransfer.items || []);
    if (!items.length) return true;
    return items.some((item) => {
      if (item.kind !== "file") return false;
      return !item.type || item.type.startsWith("audio/") || isAudioName(item.getAsFile()?.name) || isMidiFile(item.getAsFile());
    });
  }
  return Array.from(dataTransfer.files || []).some((file) => isAudioFile(file) || isMidiFile(file));
}

export const hasAudioFiles = hasImportableFiles;

function isAudioFile(file) {
  return Boolean(file && (String(file.type || "").startsWith("audio/") || isAudioName(file.name)));
}

function isAudioName(name = "") {
  return /\.(mp3|wav|m4a|aif|aiff|flac|ogg|aac)$/i.test(name);
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function renderMusicAnalysis(analysis, { editing = false, expanded = false } = {}) {
  const key = analysis?.key;
  const tempo = analysis?.tempo;
  if (!key || !tempo) return "";
  const keyConfidence = Math.round((Number(key.confidence) || 0) * 100);
  const tempoConfidence = Math.round((Number(tempo.confidence) || 0) * 100);
  const chordList = (analysis.chords || [])
    .filter((chord) => chord.symbol && chord.symbol !== "N.C.")
    .slice(0, 10)
    .map((chord) => `${formatAnalysisTime(chord.startSec)} ${escapeHtml(chord.symbol)}`)
    .join(" · ");
  const candidates = (analysis.keyCandidates || [])
    .slice(0, 3)
    .map((candidate) => `${escapeHtml(candidate.label)} ${Math.round((Number(candidate.confidence) || 0) * 100)} 分`)
    .join(" · ");
  const warnings = (analysis.warnings || []).filter(item => typeof item === "string" && item.trim());
  return `
    <details class="file-music-analysis" ${editing || expanded ? "open" : ""}>
      <summary>本机分析 · ${escapeHtml(key.label)} · ${Number(tempo.bpm || 0).toFixed(1)} BPM${analysis.editSource === "manual" ? " · 已修正" : ""}</summary>
      <div class="music-analysis-grid">
        <span>主调 <b>${escapeHtml(key.label)}</b> <em title="特征匹配得分，不是识别准确率">${keyConfidence} 分</em></span>
        <span>速度 <b>${Number(tempo.bpm || 0).toFixed(1)} BPM</b> <em title="周期性得分，不是识别准确率">${tempoConfidence} 分</em></span>
      </div>
      ${candidates ? `<p>候选：${candidates}</p>` : ""}
      ${chordList ? `<p>和弦：${chordList}${(analysis.chords || []).length > 10 ? " · …" : ""}</p>` : '<p>未获得稳定的三和弦结果</p>'}
      ${warnings.map(warning => `<p class="analysis-note">${escapeHtml(warning)}</p>`).join("")}
      <div class="music-analysis-actions">
        <button type="button" data-act="apply-analysis-bpm" title="只调整工程起始速度与网格，不拉伸或移动音频">应用 BPM</button>
        <button type="button" data-act="toggle-analysis-editor">${editing ? "收起修正" : "修正分析"}</button>
      </div>
      ${editing ? renderMusicAnalysisEditor(analysis) : ""}
    </details>
  `;
}

function originalAnalysisTime(row, field) {
  const value = row.querySelector(`[data-field="${field}"]`).value;
  const original = Number(row.dataset[`${field}Sec`]);
  return Number.isFinite(original) && value === original.toFixed(2) ? original : value;
}

function renderMusicAnalysisEditor(analysis) {
  const noteNames = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const chords = analysis.chords || [];
  const rowHtml = chords.map((chord, index) => `
    <div class="music-analysis-chord-row" data-analysis-chord data-start-sec="${Number(chord.startSec) || 0}" data-end-sec="${Number(chord.endSec) || 0}" data-confidence="${Number(chord.confidence) || 0}">
      <span>${index + 1}</span>
      <input data-field="start" type="number" min="0" step="0.01" value="${Number(chord.startSec || 0).toFixed(2)}" aria-label="第 ${index + 1} 段开始秒数" />
      <input data-field="end" type="number" min="0" step="0.01" value="${Number(chord.endSec || 0).toFixed(2)}" aria-label="第 ${index + 1} 段结束秒数" />
      <select data-field="root" aria-label="第 ${index + 1} 段根音">
        <option value="" ${!chord.root ? "selected" : ""}>N.C.</option>
        ${noteNames.map((note) => `<option value="${note}" ${chord.root === note ? "selected" : ""}>${note}</option>`).join("")}
      </select>
      <select data-field="quality" aria-label="第 ${index + 1} 段和弦性质">
        <option value="major" ${chord.quality === "major" ? "selected" : ""}>大</option>
        <option value="minor" ${chord.quality === "minor" ? "selected" : ""}>小</option>
      </select>
    </div>
  `).join("");
  return `
    <div class="music-analysis-editor" data-analysis-editor>
      <div class="music-analysis-editor-fields">
        <label>主调
          <select data-field="key-tonic">${noteNames.map((note) => `<option value="${note}" ${analysis.key.tonic === note ? "selected" : ""}>${note}</option>`).join("")}</select>
        </label>
        <label>调式
          <select data-field="key-mode"><option value="major" ${analysis.key.mode === "major" ? "selected" : ""}>大调</option><option value="minor" ${analysis.key.mode === "minor" ? "selected" : ""}>小调</option></select>
        </label>
        <label>BPM <input data-field="tempo-bpm" type="number" min="30" max="300" step="0.1" value="${Number(analysis.tempo.bpm || 120).toFixed(1)}" /></label>
      </div>
      <p class="analysis-editor-hint">和弦边界以秒为单位；保存后会更新时间线标记，随后生成的和弦 MIDI 会使用修正结果。</p>
      ${chords.length ? `<div class="music-analysis-chord-table"><div class="music-analysis-chord-head"><span>#</span><span>开始</span><span>结束</span><span>根音</span><span>性质</span></div>${rowHtml}</div>` : '<p class="analysis-note">未识别到稳定和弦，可重新分析后再修正。</p>'}
      <button type="button" data-act="save-analysis-editor">保存修正</button>
    </div>
  `;
}

function formatAnalysisTime(seconds) {
  const value = Math.max(0, Number(seconds) || 0);
  const minutes = Math.floor(value / 60);
  const remainder = Math.floor(value % 60).toString().padStart(2, "0");
  return `${minutes}:${remainder}`;
}
