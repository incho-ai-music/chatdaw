import { logDiagnostic } from "../application/diagnostics.js";
import {
  addClipToTrack,
  addClipToNewTrack,
  addEffect,
  addPluginToTrack,
  addAutomationPoint,
  moveAutomationPoint,
  deleteAutomationPoint,
  clearAutomation,
  recordMidiNote,
  clearMidiNotesInRange,
  beginMidiTake,
  finishMidiTake,
  setMidiTakeMode,
  toggleMidiTakeMute,
  mergeMidiTakes,
  renameMidiTake,
  toggleMidiTakeHidden,
  deleteMidiTake,
  setMidiTakesHidden,
  setMidiInstrument,
  setMidiVoice,
  setMidiExternalOutput,
  clearMidiNotes,
  selectMidiRegion,
  moveMidiRegion,
  moveMidiRegionToTrack,
  resizeMidiRegion,
  crossfadeClips,
  createBusTrack,
  createReturnTrack,
  createMidiTrack,
  createTrack,
  deleteTrack,
  duplicateTrack,
  deleteReturnTrack,
  copyTrackEffects,
  deleteClip,
  deleteSelectedClips,
  deleteTimeSelection,
  duplicateSelectedClip,
  exportProjectWav,
  exportTrackStemWav,
  exportTrackStemsWav,
  freezeTrack,
  prepareExternalAudioReturn,
  unfreezeTrack,
  buildExportQueue,
  runExportQueue,
  removeEffect,
  renderClipWithPlugins,
  repeatClip,
  selectTrack,
  selectClip,
  setBpm,
  setClipFades,
  setGridDivision,
  setLoop,
  setTimeSelection,
  clearTimeSelection,
  setMasterLimiter,
  setMasterVolume,
  setPluginParam,
  slipClip,
  rippleTrimClip,
  stretchClip,
  analyzeClipTransients,
  alignClipTransients,
  setTrackPan,
  setTrackSendReverb,
  setTrackSend,
  setTrackSidechain,
  setTrackBus,
  setTrackVolume,
  buildNativeExportPlan,
  snapBeat,
  splitClip,
  togglePluginBypass,
  toggleTrackMute,
  toggleTrackSolo,
  trimClip,
  validateExportReadiness,
  buildMixPlan,
  buildMixPlanOptions,
  applyMixPlan,
  applyMixPlanToProject,
  moveClip,
  moveEffect,
  moveSelectedClips,
  zoomTimeline,
  zoomTrackHeight,
} from "../editing/commands.js";
import {
  formatParamValue,
  blacklistEffectPlugin,
  getEffectDefinition,
  getInstrumentDefinition,
  getPluginSidechainCapability,
  getPluginParameterCapability,
  listEffectPlugins,
  normalizeEffectInstance,
  openNativePluginGui,
  closeNativePluginGui,
  getNativePluginGuiState,
  setNativePluginGuiParameters,
  probeEffectPlugin,
  isKnownUnsupportedNativePlugin,
} from "../plugins/catalog.js";
import { hasImportableFiles, importAudioFiles } from "./file-panel.js";
import { importMidiFile, isMidiFile } from "../editing/midi-import.js";
import { notifyError, notifyInfo, notifySuccess } from "./notify.js";
import { colorForId, drawWaveform, getPeaks } from "./waveform.js";
import { MidiOutputAdapter } from "../midi/output.js";
import { normalizeMidiSync } from "../midi/clock.js";
import { calculateExternalCaptureWindow, ExternalAudioCapture } from "../audio/external-capture.js";
import { audioInputStatusText, listAudioInputDevices, normalizeAudioInputSettings } from "../audio/input.js";
import { appendRoundtripMeasurement, buildCalibrationStimulus, detectAudioOnset, estimateRoundtripLatencyMs, summarizeRoundtripMeasurements } from "../midi/calibration.js";
import { getMidiPitchVelocityColor } from "../midi/editor-model.js";
import { getMidiRegionContent, normalizeMidiRegions } from "../midi/regions.js";
import { clipPlaybackRate, clipSourceDurationSec } from "../audio/clip-edit.js";
import { escapeHtml } from "./dom.js";
import { createPianoRoll } from "./piano-roll/index.js";
import { initHummingInput } from "./humming-input.js";
import { initAccompaniment } from "./accompaniment.js";
import { initChordTrack } from "./chord-track.js";
import { initSongSections } from "./song-sections.js";

export function chooseAssistantAccompaniment(store, engine, args, options) {
  return initAccompaniment(store, engine).chooseForAgent(args, options);
}

export function initDaw(store, engine) {
  const accompaniment = initAccompaniment(store, engine);
  const headersEl = document.getElementById("track-headers");
  const tracksEl = document.getElementById("tracks");
  const rulerEl = document.getElementById("ruler");
  const playheadEl = document.getElementById("playhead");
  const playheadGrip = document.getElementById("playhead-grip");
  const scrollEl = document.getElementById("timeline-scroll");
  const chordTimeline = initChordTrack(store, engine, { scrollEl, headersEl, pxPerBeat, timelineBeats: effectiveTimelineBeats, accompaniment });
  const sectionTimeline = initSongSections(store, engine, { scrollEl, headersEl, pxPerBeat, timelineBeats: effectiveTimelineBeats, accompaniment });
  const bpmInput = document.getElementById("input-bpm");
  const gridInput = document.getElementById("input-grid");
  const snapInput = document.getElementById("input-snap");
  const loopInput = document.getElementById("input-loop");
  const loopStartInput = document.getElementById("input-loop-start");
  const loopEndInput = document.getElementById("input-loop-end");
  const metronomeInput = document.getElementById("input-metronome");
  const midiPunchInput = document.getElementById("input-midi-punch");
  const midiOverdubInput = document.getElementById("input-midi-overdub");
  const midiPunchStartInput = document.getElementById("input-midi-punch-start");
  const midiPunchEndInput = document.getElementById("input-midi-punch-end");
  const midiPreRollInput = document.getElementById("input-midi-preroll");
  const midiOutputSelect = document.getElementById("input-midi-output");
  const audioInputDeviceSelect = document.getElementById("input-audio-device");
  const audioInputChannelsSelect = document.getElementById("input-audio-channels");
  const audioInputRefreshButton = document.getElementById("btn-audio-devices");
  const audioInputStatus = document.getElementById("audio-input-status");
  const midiClockInput = document.getElementById("input-midi-clock");
  const midiStartDelayInput = document.getElementById("input-midi-start-delay");
  const midiOutputLatencyInput = document.getElementById("input-midi-output-latency");
  const midiCalibrationRunsInput = document.getElementById("input-midi-calibration-runs");
  const midiRecordButton = document.getElementById("btn-midi-record");
  const midiRecordStatus = document.getElementById("midi-record-status");
  const midiCaptureButton = document.getElementById("btn-midi-capture");
  const midiCaptureStatus = document.getElementById("midi-capture-status");
  const audioRecordButton = document.getElementById("btn-audio-record");
  const audioRecordStatus = document.getElementById("audio-record-status");
  const audioMonitorButton = document.getElementById("btn-audio-monitor");
  const audioMonitorStatus = document.getElementById("audio-monitor-status");
  const midiCalibrationButton = document.getElementById("btn-midi-calibrate");
  const midiCalibrationStatus = document.getElementById("midi-calibration-status");
  const readout = document.getElementById("playhead-readout");
  const selLabel = document.getElementById("selection-label");
  const playBtn = document.getElementById("btn-play");
  const selectionTools = document.getElementById("selection-tools");
  const timeSelectionTools = document.getElementById("time-selection-tools");
  const timeSelectionLabel = document.getElementById("time-selection-label");
  const pointerToolButton = document.getElementById("btn-pointer-tool");
  const rangeToolButton = document.getElementById("btn-range-tool");
  const rippleButton = document.getElementById("btn-ripple");
  const layout = document.querySelector(".layout");
  const filesToggleButton = document.getElementById("btn-toggle-files");
  const filesCollapseButton = document.getElementById("btn-collapse-files");
  const agentToggleButton = document.getElementById("btn-toggle-agent");
  const focusDawButton = document.getElementById("btn-focus-daw");
  const inspectorToggleButton = document.getElementById("btn-toggle-inspector");
  const clipBank = document.getElementById("clip-bank");
  const clipBankButton = document.getElementById("btn-clip-bank");
  const trackZoomOutButton = document.getElementById("btn-track-zoom-out");
  const trackZoomInButton = document.getElementById("btn-track-zoom-in");
  const bankGrid = document.getElementById("clip-bank-grid");
  const inspWave = document.getElementById("insp-wave");
  const inspName = document.getElementById("insp-clip-name");
  const inspStats = document.getElementById("insp-clip-stats");
  const previewOriginalButton = document.getElementById("btn-preview-original");
  const previewProcessedButton = document.getElementById("btn-preview-processed");
  const previewStopButton = document.getElementById("btn-preview-stop");
  const previewStatus = document.getElementById("clip-preview-status");
  const inspPan = document.getElementById("insp-pan");
  const inspPanKnob = document.getElementById("insp-pan-knob");
  const inspGainReadout = document.getElementById("insp-gain-readout");
  const inspSendReverbReadout = document.getElementById("insp-send-reverb-readout");
  const inspFadeInReadout = document.getElementById("insp-fade-in-readout");
  const inspFadeOutReadout = document.getElementById("insp-fade-out-readout");
  const inspGain = document.getElementById("insp-gain");
  const inspSendReverb = document.getElementById("insp-send-reverb");
  const inspFadeIn = document.getElementById("insp-fade-in");
  const inspFadeOut = document.getElementById("insp-fade-out");
  const inspFadeReadout = document.getElementById("insp-fade-readout");
  const inspStretchDuration = document.getElementById("insp-stretch-duration");
  const inspStretchReadout = document.getElementById("insp-stretch-readout");
  const inspTransientStatus = document.getElementById("insp-transient-status");
  const stretchApplyButton = document.getElementById("btn-apply-stretch");
  const detectTransientsButton = document.getElementById("btn-detect-transients");
  const alignTransientsButton = document.getElementById("btn-align-transients");
  const effectRack = document.getElementById("effect-rack");
  const pianoRollPanel = document.getElementById("piano-roll-panel");
  const midiTakePanel = document.getElementById("midi-take-panel");
  const automationPanel = document.getElementById("automation-panel");
  const automationToolbar = document.getElementById("automation-toolbar");
  const automationModeButton = document.getElementById("btn-automation-mode");
  const automationParamSelect = document.getElementById("automation-param-select");
  const automationParamCount = document.getElementById("automation-param-count");
  const automationClearButton = document.getElementById("btn-automation-clear");
  const masterGain = document.getElementById("master-gain");
  const masterPeak = document.getElementById("master-peak");
  const masterRms = document.getElementById("master-rms");
  const masterReadout = document.getElementById("master-readout");
  const mixerView = document.getElementById("mixer-view");
  const mixerChannels = document.getElementById("mixer-channels");
  const mixerSummary = document.getElementById("mixer-summary");
  const mixerOpenButton = document.getElementById("btn-mixer-view");
  const mixerCloseButton = document.getElementById("btn-mixer-close");
  const mixPlanPanel = document.getElementById("mix-plan-panel");
  const mixPlanToggleButton = document.getElementById("btn-mix-plan");
  const mixPlanTargetLufs = document.getElementById("mix-plan-target-lufs");
  const mixPlanProfile = document.getElementById("mix-plan-profile");
  const mixPlanSummary = document.getElementById("mix-plan-summary");
  const mixPlanChanges = document.getElementById("mix-plan-changes");
  const mixPlanOptions = document.getElementById("mix-plan-options");
  const mixPlanRecommendations = document.getElementById("mix-plan-recommendations");
  const mixPlanDiff = document.getElementById("mix-plan-diff");
  const buildMixPlanButton = document.getElementById("btn-build-mix-plan");
  const applyMixPlanButton = document.getElementById("btn-apply-mix-plan");
  const previewMixOriginalButton = document.getElementById("btn-preview-mix-original");
  const previewMixProposedButton = document.getElementById("btn-preview-mix-proposed");
  const previewMixAppliedButton = document.getElementById("btn-preview-mix-applied");
  const stopMixPreviewButton = document.getElementById("btn-stop-mix-preview");
  const mixPlanPreviewStatus = document.getElementById("mix-plan-preview-status");
  const dawPanel = document.getElementById("panel-daw");
  const inspector = document.getElementById("inspector");
  const inspectorResizer = document.getElementById("inspector-resizer");
  const inspectorCollapseButton = document.getElementById("btn-inspector-collapse");
  const exportButton = document.getElementById("btn-export");
  const exportStemButton = document.getElementById("btn-export-stem");
  const exportAllStemsButton = document.getElementById("btn-export-all-stems");
  const exportQueueButton = document.getElementById("btn-export-queue");
  const stemTargetLufsSelect = document.getElementById("stem-target-lufs");
  const exportCancelButton = document.getElementById("btn-export-cancel");
  const projectName = document.getElementById("project-name");
  const projectSaveStatus = document.getElementById("project-save-status");
  const pluginEditor = document.getElementById("plugin-editor");
  const pluginEditorTitle = document.getElementById("plugin-editor-title");
  const pluginEditorSubtitle = document.getElementById("plugin-editor-subtitle");
  const pluginEditorBody = document.getElementById("plugin-editor-body");
  const pluginEditorClose = document.getElementById("plugin-editor-close");
  const trackContextMenu = document.getElementById("track-context-menu");
  const clipContextMenu = document.getElementById("clip-context-menu");

  let dragState = null;
  let dragAutoScrollFrame = 0;
  let automationDragState = null;
  let automationSelectedPoint = null;
  let automationMode = false;
  const expandedTrackMore = new Set();
  let trackRangeState = null;
  let timelineTool = "pointer";
  let rippleMode = false;
  let exportingProject = false;
  let exportController = null;
  let freezingTrackId = "";
  let freezeController = null;
  let playheadDragState = null;
  let rulerSelectionState = null;
  let clipPreviewState = { state: "idle", mode: "", message: "" };
  const mixPlanState = {
    open: false,
    plan: null,
    options: null,
    revision: -1,
    original: null,
    proposed: null,
    applied: null,
    wasApplied: false,
    difference: null,
    busy: false,
  };
  const touchPoints = new Map();
  let pinchState = null;

  const workspacePanels = (() => {
    try {
      const saved = JSON.parse(localStorage.getItem("chatdaw.workspace-panels") || "null");
      return {
        files: saved?.files !== false,
        agent: saved?.agent === true,
        focus: saved?.focus === true,
        inspector: saved?.inspector !== false,
      };
    } catch {
      return { files: true, agent: false, focus: false, inspector: true };
    }
  })();

  function setTimelineTool(tool) {
    timelineTool = tool === "range" ? "range" : "pointer";
    pointerToolButton?.setAttribute("aria-pressed", String(timelineTool === "pointer"));
    rangeToolButton?.setAttribute("aria-pressed", String(timelineTool === "range"));
    tracksEl?.setAttribute("data-tool", timelineTool);
  }

  function usesRangeTool(event) {
    return timelineTool === "range" || event.metaKey || event.ctrlKey;
  }

  function setRippleMode(enabled) {
    rippleMode = Boolean(enabled);
    rippleButton?.setAttribute("aria-pressed", String(rippleMode));
    rippleButton?.classList.toggle("active", rippleMode);
  }

  function renderWorkspacePanels() {
    layout?.classList.toggle("files-collapsed", !workspacePanels.files);
    layout?.classList.toggle("agent-collapsed", !workspacePanels.agent);
    layout?.classList.toggle("focus-mode", workspacePanels.focus);
    filesToggleButton?.setAttribute("aria-pressed", String(workspacePanels.files));
    agentToggleButton?.setAttribute("aria-pressed", String(workspacePanels.agent));
    focusDawButton?.setAttribute("aria-pressed", String(workspacePanels.focus));
    dawPanel?.classList.toggle("inspector-collapsed", !workspacePanels.inspector);
    inspectorToggleButton?.setAttribute("aria-pressed", String(workspacePanels.inspector));
    inspectorCollapseButton?.setAttribute("aria-expanded", String(workspacePanels.inspector));
    if (inspectorCollapseButton) {
      inspectorCollapseButton.textContent = workspacePanels.inspector ? "⌄ 收起" : "⌃ 展开";
      inspectorCollapseButton.title = workspacePanels.inspector ? "收起轨道细节" : "展开轨道细节";
      inspectorCollapseButton.setAttribute("aria-label", inspectorCollapseButton.title);
    }
  }

  function setWorkspacePanel(panel, open) {
    if (panel === "focus") {
      workspacePanels.focus = Boolean(open);
    } else {
      workspacePanels[panel] = Boolean(open);
      if (open && (panel === "files" || panel === "agent")) workspacePanels.focus = false;
    }
    localStorage.setItem("chatdaw.workspace-panels", JSON.stringify(workspacePanels));
    renderWorkspacePanels();
  }

  function openInspectorForTrack(trackId) {
    if (!trackId) return;
    selectTrack(store, trackId);
    setWorkspacePanel("inspector", true);
    requestAnimationFrame(() => {
      if (inspector?.style.height) setInspectorHeight(inspector.getBoundingClientRect().height, { persist: false });
    });
  }

  function hideTrackContextMenu() {
    if (!trackContextMenu) return;
    trackContextMenu.hidden = true;
    contextTrackId = null;
  }

  function hideClipContextMenu() {
    if (!clipContextMenu) return;
    clipContextMenu.hidden = true;
    contextClipId = null;
  }

  function showTrackContextMenu(track, clientX, clientY) {
    if (!trackContextMenu) return;
    contextTrackId = track.id;
    trackContextMenu.hidden = false;
    const margin = 8;
    const left = Math.min(Math.max(margin, clientX), window.innerWidth - trackContextMenu.offsetWidth - margin);
    const top = Math.min(Math.max(margin, clientY), window.innerHeight - trackContextMenu.offsetHeight - margin);
    trackContextMenu.style.left = `${left}px`;
    trackContextMenu.style.top = `${top}px`;
    trackContextMenu.querySelector("[role=menuitem]")?.focus();
  }

  function runTrackContextAction(action) {
    const track = store.project.tracks.find((item) => item.id === contextTrackId);
    hideTrackContextMenu();
    if (!track) return;
    try {
      if (action === "select") {
        selectTrack(store, track.id);
        return;
      }
      if (action === "duplicate") {
        const clone = duplicateTrack(store, { trackId: track.id });
        notifySuccess(`已复制音轨：${clone.name}`);
        return;
      }
      if (action === "delete") {
        const hasContent = Boolean(track.clips?.length || track.midiNotes?.length || track.takes?.length);
        if (hasContent && !window.confirm(`删除音轨「${track.name}」及其中内容？`)) return;
        deleteTrack(store, track.id, { force: true });
        notifySuccess(`已删除音轨：${track.name}`);
      }
    } catch (error) {
      notifyError(error.message || "音轨操作失败");
    }
  }

  function showClipContextMenu(clip, clientX, clientY) {
    if (!clipContextMenu) return;
    contextClipId = clip.id;
    clipContextMenu.hidden = false;
    const margin = 8;
    const left = Math.min(Math.max(margin, clientX), window.innerWidth - clipContextMenu.offsetWidth - margin);
    const top = Math.min(Math.max(margin, clientY), window.innerHeight - clipContextMenu.offsetHeight - margin);
    clipContextMenu.style.left = `${left}px`;
    clipContextMenu.style.top = `${top}px`;
    clipContextMenu.querySelector("[role=menuitem]")?.focus();
  }

  function runClipContextAction(action) {
    const found = store.findClip(contextClipId);
    hideClipContextMenu();
    if (!found) return;
    try {
      selectClip(store, found.clip.id);
      if (action === "select") return;
      if (action === "duplicate") {
        const copy = duplicateSelectedClip(store, engine);
        notifySuccess(`已复制片段：${Array.isArray(copy) ? copy.length : 1} 个`);
        return;
      }
      if (action === "split") {
        splitClip(store, engine, { clipId: found.clip.id, atBeat: engine.getPlayheadBeat() });
        notifySuccess("已在播放头分割片段");
        return;
      }
      if (action === "delete") {
        deleteClip(store, found.clip.id);
        notifySuccess("已删除片段");
      }
    } catch (error) {
      notifyError(error.message || "片段操作失败");
    }
  }

  trackContextMenu?.addEventListener("click", (e) => {
    const action = e.target.closest("[data-track-context-action]")?.dataset.trackContextAction;
    if (action) runTrackContextAction(action);
  });
  clipContextMenu?.addEventListener("click", (e) => {
    const action = e.target.closest("[data-clip-context-action]")?.dataset.clipContextAction;
    if (action) runClipContextAction(action);
  });
  document.addEventListener("pointerdown", (e) => {
    if ((!trackContextMenu?.hidden && trackContextMenu?.contains(e.target)) || (!clipContextMenu?.hidden && clipContextMenu?.contains(e.target))) return;
    hideTrackContextMenu();
    hideClipContextMenu();
  }, true);
  let rangeHistoryActive = false;
  const beginRangeHistory = (event) => {
    const input = event.target.closest?.("input[type=range]");
    if (!input || input.disabled || rangeHistoryActive) return;
    rangeHistoryActive = true;
    store.beginHistoryGroup();
  };
  const endRangeHistory = () => {
    if (!rangeHistoryActive) return;
    rangeHistoryActive = false;
    store.endHistoryGroup();
  };
  document.addEventListener("pointerdown", beginRangeHistory, true);
  document.addEventListener("focusin", beginRangeHistory, true);
  window.addEventListener("pointerup", endRangeHistory);
  window.addEventListener("blur", endRangeHistory);
  document.addEventListener("focusout", (event) => {
    if (event.target.matches?.("input[type=range]") && !event.relatedTarget?.closest?.("input[type=range]")) {
      endRangeHistory();
    }
  }, true);
  document.addEventListener("contextmenu", (e) => {
    if (trackContextMenu?.contains(e.target) || clipContextMenu?.contains(e.target) || e.target.closest(".track-header") || e.target.closest(".clip")) return;
    hideTrackContextMenu();
    hideClipContextMenu();
  }, true);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      hideTrackContextMenu();
      hideClipContextMenu();
    }
  });
  window.addEventListener("resize", () => {
    hideTrackContextMenu();
    hideClipContextMenu();
  });

  renderWorkspacePanels();
  store.subscribeSaveStatus(({ state, lastSavedAt, error }) => {
    if (!projectSaveStatus) return;
    if (state === "pending") {
      projectSaveStatus.textContent = "保存中…";
      projectSaveStatus.className = "save-status pending";
      projectSaveStatus.title = "正在自动保存工程";
      return;
    }
    if (state === "error") {
      projectSaveStatus.textContent = "保存失败";
      projectSaveStatus.className = "save-status error";
      projectSaveStatus.title = error || "无法写入本地工程";
      return;
    }
    const time = lastSavedAt ? new Date(lastSavedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
    projectSaveStatus.textContent = time ? `已保存 ${time}` : "已保存";
    projectSaveStatus.className = "save-status";
    projectSaveStatus.title = "工程已自动保存到本机";
  });
  if (filesToggleButton) filesToggleButton.onclick = () => setWorkspacePanel("files", !workspacePanels.files);
  if (filesCollapseButton) filesCollapseButton.onclick = () => setWorkspacePanel("files", false);
  if (agentToggleButton) agentToggleButton.onclick = () => setWorkspacePanel("agent", !workspacePanels.agent);
  if (focusDawButton) focusDawButton.onclick = () => setWorkspacePanel("focus", !workspacePanels.focus);
  if (inspectorToggleButton) inspectorToggleButton.onclick = () => setWorkspacePanel("inspector", !workspacePanels.inspector);
  if (inspectorCollapseButton) {
    // 按钮位于可拖动的 resizer 内，必须在 pointer 阶段阻止父级开始拖拽。
    inspectorCollapseButton.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    inspectorCollapseButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      setWorkspacePanel("inspector", !workspacePanels.inspector);
    });
  }
  let scrollSyncing = false;
  let renderToken = 0;
  let pluginEditorState = null;
  let pluginEditorRangeWriting = false;
  let pluginEditorRangePointerId = null;
  let pluginEditorRefreshPending = false;
  let mixerOpen = false;
  let clipBankOpen = false;
  let contextTrackId = null;
  let contextClipId = null;
  let midiAccess = null;
  let midiRecording = null;
  let externalAudioCapture = null;
  let audioRecording = null;
  let audioInputMonitor = null;
  let audioInputDevices = [];
  let nativeRealtimeDevices = [];
  let nativeRealtimeState = null;
  let nativeRealtimeLoading = false;
  let nativeRealtimeError = "";
  let nativeRealtimeInputDeviceId = "";
  let nativeRealtimeOutputDeviceId = "";
  let nativeRealtimeParamTimer = 0;
  const nativeRealtimePendingParams = new Map();
  let nativeGuiEffectId = "";
  let nativeGuiSyncTimer = 0;
  let nativeGuiSyncBusy = false;
  let nativeGuiParamTimer = 0;
  const nativeGuiPendingParams = new Map();
  const nativeGuiObservedParams = new Map();
  let nativeGuiRuntime = { effectId: "", state: "idle", error: "", lastSyncAt: 0 };
  let timelineRealtimeError = "";
  let timelineRealtimeUiState = "";
  let timelineDiagnosticUpdatedAt = 0;
  let timelineRealtimeParamTimer = 0;
  const timelineRealtimePendingParams = new Map();
  const VST3_REALTIME_PROFILES = {
    low: {
      key: "low", label: "低延迟", blockFrames: 256, minOutputBlocks: 2,
      maxOutputBlocks: 6, maxInFlight: 2, maxQueued: 3,
    },
    balanced: {
      key: "balanced", label: "平衡", blockFrames: 512, minOutputBlocks: 3,
      maxOutputBlocks: 8, maxInFlight: 4, maxQueued: 6,
    },
    stable: {
      key: "stable", label: "稳定", blockFrames: 1024, minOutputBlocks: 4,
      maxOutputBlocks: 12, maxInFlight: 4, maxQueued: 6,
    },
  };
  let vst3RealtimeProfileKey = (() => {
    try {
      const saved = window.localStorage.getItem("chatdaw:vst3-realtime-profile");
      return VST3_REALTIME_PROFILES[saved] ? saved : "balanced";
    } catch {
      return "balanced";
    }
  })();
  function vst3RealtimeProfile() {
    return VST3_REALTIME_PROFILES[vst3RealtimeProfileKey] || VST3_REALTIME_PROFILES.balanced;
  }
  function vst3BridgeLatencyMs(profile = vst3RealtimeProfile()) {
    const sampleRate = Number(engine.ctx?.sampleRate) || 44100;
    return (profile.blockFrames * profile.minOutputBlocks / sampleRate) * 1000;
  }
  const midiOutput = new MidiOutputAdapter();
  const {
    render: renderPianoRoll,
    setView: setPianoView,
    zoom: zoomPianoRoll,
    updatePlayback: updatePianoPlayback,
  } = createPianoRoll({
    store,
    engine,
    panel: pianoRollPanel,
    midiOutput,
    auditionMidiNote,
    snapBeatForPointer,
    onOpenInstrument: (track) => {
      const config = track.instrumentConfig;
      if (config?.type !== "native-au-instrument") throw new Error("当前 MIDI 轨没有配置 AU 音源");
      const bindingId = `instrument:${track.id}`;
      void openNativePluginGui({ ...config, id: bindingId, pluginId: config.pluginId }).then(() => {
        startNativeGuiSync(bindingId);
        notifySuccess(`已打开 ${config.name} 原生界面`);
      }).catch((error) => notifyError(error.message));
    },
  });
  const keyboardNotes = new Map();
  const keyboardPitchMap = {
    z: 60, s: 61, x: 62, d: 63, c: 64, v: 65, g: 66, b: 67, h: 68, n: 69, j: 70, m: 71,
    q: 72, 2: 73, w: 74, 3: 75, e: 76, r: 77, 5: 78, t: 79, 6: 80, y: 81, 7: 82, u: 83,
  };
  engine.setMidiOutputAdapter(midiOutput);
  engine.onRealtimeAUState = (state) => {
    const nextError = state.automationError || "";
    if (state.state === timelineRealtimeUiState && nextError === timelineRealtimeError) {
      if (pluginEditorState && Date.now() - timelineDiagnosticUpdatedAt > 1000) {
        timelineDiagnosticUpdatedAt = Date.now();
        const context = getPluginEditorContext();
        const target = pluginEditor.querySelector(".plugin-realtime-diagnostic");
        const route = Object.values(state.routes || {}).find(item => item.effectIds?.includes(context?.effect.id));
        if (target && context?.effect.provider === "native:vst3" && route) {
          const template = document.createElement("template");
          template.innerHTML = vst3RealtimeDiagnosticHtml(context.effect, route);
          target.replaceWith(template.content.firstElementChild);
        }
      }
      return;
    }
    timelineRealtimeUiState = state.state || "idle";
    timelineRealtimeError = nextError;
    if (pluginEditorState) renderPluginEditor();
  };

  function selectedMidiTrack() {
    const track = store.project.tracks.find((item) => item.id === store.project.selectedTrackId);
    return track?.kind === "midi" ? track : null;
  }

  function midiRecordingSettings() {
    return store.project.midiRecording || {
      punchEnabled: false,
      punchStartBeat: 0,
      punchEndBeat: 16,
      preRollBeats: 0,
      overdub: true,
    };
  }

  function midiSyncSettings() {
    return normalizeMidiSync(store.project.midiSync);
  }

  function updateMidiOutputOptions() {
    if (!midiOutputSelect) return;
    const selected = midiOutput.outputId;
    const outputs = midiOutput.listOutputs();
    midiOutputSelect.innerHTML = `<option value="">无输出</option>${outputs.map((output) => `<option value="${escapeHtml(output.id)}">${escapeHtml(output.name || output.id || "MIDI 输出")}</option>`).join("")}`;
    midiOutputSelect.value = outputs.some((output) => output.id === selected) ? selected : "";
  }

  function audioInputSettings() {
    return normalizeAudioInputSettings(store.project.audioInput);
  }

  function updateAudioInputUi() {
    const settings = audioInputSettings();
    if (audioInputDeviceSelect) audioInputDeviceSelect.value = settings.deviceId;
    if (audioInputChannelsSelect) audioInputChannelsSelect.value = String(settings.channelCount);
    if (audioInputStatus) audioInputStatus.textContent = audioInputStatusText(settings);
  }

  async function refreshAudioInputDevices({ requestPermission = false } = {}) {
    if (!navigator.mediaDevices?.enumerateDevices) {
      if (audioInputStatus) audioInputStatus.textContent = "浏览器不支持设备枚举";
      return [];
    }
    try {
      if (requestPermission && navigator.mediaDevices.getUserMedia) {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        for (const track of stream.getTracks?.() || []) track.stop();
      }
      audioInputDevices = await listAudioInputDevices(navigator.mediaDevices);
      const selectedId = audioInputSettings().deviceId;
      audioInputDeviceSelect.innerHTML = `<option value="">默认输入</option>${audioInputDevices.map((device) => `<option value="${escapeHtml(device.id)}">${escapeHtml(device.label)}</option>`).join("")}`;
      audioInputDeviceSelect.value = audioInputDevices.some((device) => device.id === selectedId) ? selectedId : "";
      if (audioInputStatus && !audioInputSettings().lastCaptureAt) audioInputStatus.textContent = audioInputDevices.length ? `${audioInputDevices.length} 个输入设备` : "未发现输入设备";
      return audioInputDevices;
    } catch (error) {
      if (audioInputStatus) audioInputStatus.textContent = "未获得输入设备权限";
      notifyInfo(`音频输入设备不可用：${error.message}`);
      return [];
    }
  }

  function updateAudioInputSettings(patch) {
    store.project.audioInput = normalizeAudioInputSettings({
      ...audioInputSettings(),
      ...patch,
      lastCaptureAt: "",
      lastCaptureFormat: "",
    });
    store.emit();
    updateAudioInputUi();
  }

  function updateMidiRecordUi() {
    const active = Boolean(midiRecording);
    midiRecordButton.classList.toggle("active", active);
    midiRecordButton.setAttribute("aria-pressed", String(active));
    midiRecordStatus.textContent = active
      ? `录制 MIDI${midiRecording.punch ? " · Punch" : ""}${midiRecording.overdub ? " · Overdub" : " · 覆盖"}`
      : "未录制";
  }

  function updateMidiCaptureUi(active = Boolean(externalAudioCapture)) {
    midiCaptureButton.classList.toggle("active", active);
    midiCaptureButton.setAttribute("aria-pressed", String(active));
    midiCaptureStatus.textContent = active ? "采集中…" : "未采集";
  }

  function updateAudioRecordUi(active = Boolean(audioRecording)) {
    audioRecordButton?.classList.toggle("active", active);
    audioRecordButton?.setAttribute("aria-pressed", String(active));
    if (audioRecordStatus) audioRecordStatus.textContent = active
      ? `录音中 · ${audioRecording?.trackName || "音轨"}`
      : "未录音";
  }

  function updateAudioMonitorUi(active = Boolean(audioInputMonitor)) {
    audioMonitorButton?.classList.toggle("active", active);
    audioMonitorButton?.setAttribute("aria-pressed", String(active));
    if (audioMonitorStatus) audioMonitorStatus.textContent = active ? "监听中" : "未监听";
  }

  function midiCalibrationSettings() {
    return normalizeMidiSync(store.project.midiSync);
  }

  function updateMidiCalibrationStatus() {
    if (!midiCalibrationStatus) return;
    const settings = midiCalibrationSettings();
    const summary = summarizeRoundtripMeasurements(settings.latencyMeasurements);
    if (!summary.accepted.length || !Number.isFinite(settings.roundtripLatencyMs)) {
      midiCalibrationStatus.textContent = "未测量";
      return;
    }
    midiCalibrationStatus.textContent = `${settings.latencyMeasurements.length} 次 · 中值 ${Math.round(summary.medianMs)} ms · 抖动 ${summary.jitterMs.toFixed(1)} ms`;
  }

  function recordNoteOn(pitch, velocity) {
    if (!midiRecording || midiRecording.active.has(pitch)) return;
    const currentBeat = engine.getPlayheadBeat();
    if (midiRecording.punch && (currentBeat < midiRecording.punchStart || currentBeat >= midiRecording.punchEnd)) return;
    const startBeat = Math.max(midiRecording.startBeat, midiRecording.punchStart, currentBeat);
    midiRecording.active.set(pitch, { pitch, velocity, startBeat });
    midiOutput.sendNoteOn(pitch, velocity, selectedMidiTrack()?.midiChannel || 0);
  }

  function auditionMidiNote(track, pitch, velocity = 0.8) {
    if (track?.instrumentConfig?.type === "external-midi") {
      midiOutput.sendNoteOn(pitch, velocity, track.midiChannel || 0);
      window.setTimeout(() => midiOutput.sendNoteOff(pitch, track.midiChannel || 0), 160);
      return;
    }
    void engine.auditionMidiNote(track, pitch, velocity).catch(() => {});
  }

  function recordNoteOff(pitch) {
    if (!midiRecording) return;
    const active = midiRecording.active.get(pitch);
    if (!active) return;
    midiRecording.active.delete(pitch);
    const currentBeat = midiRecording.punch
      ? Math.min(midiRecording.punchEnd, engine.getPlayheadBeat())
      : engine.getPlayheadBeat();
    const endBeat = Math.max(active.startBeat + 0.0625, currentBeat);
    if (endBeat <= active.startBeat) return;
    recordMidiNote(store, {
      trackId: midiRecording.trackId,
      pitch: active.pitch,
      velocity: active.velocity,
      startBeat: active.startBeat,
      durationBeats: endBeat - active.startBeat,
      takeId: midiRecording.takeId,
    });
    midiOutput.sendNoteOff(pitch, selectedMidiTrack()?.midiChannel || 0);
  }

  function finishMidiRecording() {
    if (!midiRecording) return;
    const currentRecording = midiRecording;
    for (const pitch of Array.from(currentRecording.active.keys())) recordNoteOff(pitch);
    midiOutput.panic();
    try {
      finishMidiTake(store, {
        trackId: currentRecording.trackId,
        takeId: currentRecording.takeId,
        endBeat: currentRecording.punch ? currentRecording.punchEnd : engine.getPlayheadBeat(),
      });
    } catch {
      // 录音轨可能已被删除，仍需释放输入和播放状态。
    }
    const startedPlayback = midiRecording.startedPlayback;
    midiRecording = null;
    keyboardNotes.clear();
    updateMidiRecordUi();
    if (startedPlayback && engine.playing) engine.pause();
    notifySuccess("MIDI 录制已停止");
  }

  function maybeFinishPunch(beat) {
    if (midiRecording?.punch && beat >= midiRecording.punchEnd - 0.01) finishMidiRecording();
  }

  window.addEventListener("chatdaw:midi-track-deleted", (event) => {
    if (midiRecording?.trackId === event.detail?.trackId) finishMidiRecording();
  });

  async function ensureMidiAccess() {
    if (midiAccess || !navigator.requestMIDIAccess) return midiAccess;
    try {
      midiAccess = await navigator.requestMIDIAccess();
      const bindInputs = () => {
        for (const input of midiAccess.inputs.values()) input.onmidimessage = onMidiMessage;
      };
      bindInputs();
      midiAccess.onstatechange = bindInputs;
      midiOutput.setAccess(midiAccess);
      updateMidiOutputOptions();
    } catch {
      notifyInfo("未获得 MIDI 设备权限，可使用电脑键盘录制");
    }
    return midiAccess;
  }

  function onMidiMessage(event) {
    const data = event.data || [];
    const command = Number(data[0]) & 0xf0;
    const pitch = Number(data[1]);
    const velocity = Number(data[2]) / 127;
    if (command === 0x90 && velocity > 0) recordNoteOn(pitch, velocity);
    if (command === 0x80 || (command === 0x90 && velocity === 0)) recordNoteOff(pitch);
  }

  async function toggleMidiRecording() {
    if (midiRecording) {
      finishMidiRecording();
      return;
    }
    const track = selectedMidiTrack();
    if (!track) {
      notifyInfo("请先选中 MIDI 音轨");
      return;
    }
    await ensureMidiAccess();
    const currentBeat = engine.getPlayheadBeat();
    const settings = midiRecordingSettings();
    const punch = settings.punchEnabled;
    const overdub = settings.overdub;
    const punchStart = punch ? settings.punchStartBeat : currentBeat;
    const punchEnd = punch
      ? Math.max(punchStart + (Number(store.project.gridDivision) || 0.25), settings.punchEndBeat)
      : Infinity;
    const preRoll = punch ? settings.preRollBeats : 0;
    if (punch && (currentBeat < punchStart - preRoll || currentBeat >= punchEnd)) engine.setPlayheadBeat(Math.max(0, punchStart - preRoll));
    if (!overdub) {
      clearMidiNotesInRange(store, {
        trackId: track.id,
        startBeat: punch ? punchStart : currentBeat,
        endBeat: punch ? punchEnd : Infinity,
      });
    }
    const startedPlayback = !engine.playing;
    midiRecording = {
      trackId: track.id,
      startBeat: punch ? punchStart : currentBeat,
      punch,
      punchStart,
      punchEnd,
      preRoll,
      overdub,
      startedPlayback,
      active: new Map(),
    };
    const take = beginMidiTake(store, { trackId: track.id, startBeat: punch ? punchStart : currentBeat, endBeat: punch ? punchEnd : 0 });
    midiRecording.takeId = take.id;
    updateMidiRecordUi();
    if (startedPlayback) await engine.play();
    notifyInfo(`MIDI 录制已开始：${punch ? "Punch 区间" : "从当前播放头"} · ${overdub ? "Overdub 叠录" : "覆盖已有音符"}`);
  }

  async function toggleExternalAudioCapture() {
    if (externalAudioCapture) {
      externalAudioCapture.stop();
      return;
    }
    const midiTrack = selectedMidiTrack();
    if (!midiTrack || midiTrack.instrumentConfig?.type !== "external-midi") {
      notifyInfo("请先选中使用外部 MIDI 音源的 MIDI 音轨");
      return;
    }
    if (!midiOutput.selectedOutput()) {
      notifyInfo("请先在顶部选择 MIDI 输出设备");
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      notifyError("当前浏览器不支持音频输入采集");
      return;
    }
    const loop = store.project.loop || {};
    const startBeat = loop.enabled ? Number(loop.startBeat) || 0 : Math.max(0, engine.getPlayheadBeat());
    const endBeat = loop.enabled
      ? Math.max(startBeat + 0.0625, Number(loop.endBeat) || startBeat + 16)
      : Math.max(startBeat + 0.25, Number(store.project.timelineBeats) || startBeat + 16);
    const captureWindow = calculateExternalCaptureWindow({
      startBeat,
      endBeat,
      bpm: store.project.bpm,
      outputLatencyMs: midiSyncSettings().outputLatencyMs,
    });
    const captureProject = store.project, captureLoop = store.project.loop;
    const previousLoopEnabled = Boolean(captureLoop?.enabled);
    let transportStarted = false;
    const { publish, assertCurrent } = prepareExternalAudioReturn(store, { trackId: midiTrack.id, startBeat: captureWindow.captureStartBeat });
    const restoreTransport = () => {
      if (!transportStarted) return;
      transportStarted = false;
      if (store.project !== captureProject) return;
      if (engine.playing) engine.pause();
      if (store.project.loop === captureLoop && captureLoop.enabled === false) captureLoop.enabled = previousLoopEnabled;
    };
    externalAudioCapture = new ExternalAudioCapture();
    updateMidiCaptureUi(true);
    try {
      const result = await externalAudioCapture.record({
        durationMs: captureWindow.durationSec * 1000,
        audioInput: audioInputSettings(),
        onStarted: async () => {
          if (store.project !== captureProject || store.projectImportActive) throw new Error("工程已切换，未启动旧回录播放");
          assertCurrent();
          transportStarted = true;
          captureLoop.enabled = false;
          engine.setPlayheadBeat(captureWindow.captureStartBeat);
          await engine.play();
        },
      });
      restoreTransport();
      const { file } = await publish(result);
      notifySuccess(`外部音频已录入并上轨：${file.name}`);
    } catch (err) {
      restoreTransport();
      notifyError(`外部音频采集失败：${err.message}`);
    } finally {
      externalAudioCapture = null;
      updateMidiCaptureUi(false);
    }
  }

  function audioRecordingTarget() {
    const selected = store.project.tracks.find((track) => track.id === store.project.selectedTrackId);
    if (selected?.kind === "audio" && !selected.clips?.length) return selected;
    return createTrack(store, `录音 ${store.project.tracks.filter((track) => track.kind === "audio").length + 1}`);
  }

  async function toggleAudioRecording() {
    if (audioRecording) {
      audioRecording.capture?.stop();
      return;
    }
    if (externalAudioCapture || !navigator.mediaDevices?.getUserMedia) {
      notifyInfo(externalAudioCapture ? "外部 MIDI 回传采集正在使用音频输入" : "当前浏览器不支持音频输入采集");
      return;
    }
    const target = audioRecordingTarget();
    const settings = audioInputSettings();
    const monitor = Boolean(audioInputMonitor);
    if (audioInputMonitor) {
      audioInputMonitor.stopMonitor();
      audioInputMonitor = null;
      updateAudioMonitorUi(false);
    }
    const currentBeat = Math.max(0, engine.getPlayheadBeat());
    const punch = Boolean(store.project.midiRecording?.punchEnabled);
    const punchStart = punch ? Math.max(0, Number(store.project.midiRecording?.punchStartBeat) || currentBeat) : currentBeat;
    const punchEnd = punch ? Math.max(punchStart + 0.25, Number(store.project.midiRecording?.punchEndBeat) || punchStart + 16) : 0;
    const loop = store.project.loop || {};
    const fixedWindow = punch || loop.enabled;
    const startBeat = punch ? punchStart : loop.enabled ? Math.max(0, Number(loop.startBeat) || 0) : currentBeat;
    const endBeat = punch ? punchEnd : loop.enabled ? Math.max(startBeat + 0.25, Number(loop.endBeat) || startBeat + 16) : 0;
    const captureWindow = fixedWindow
      ? calculateExternalCaptureWindow({
        startBeat,
        endBeat,
        bpm: store.project.bpm,
        outputLatencyMs: midiSyncSettings().outputLatencyMs,
      })
      : { captureStartBeat: startBeat, durationSec: 0 };
    if (fixedWindow) engine.setPlayheadBeat(captureWindow.captureStartBeat);
    const recorder = new ExternalAudioCapture();
    audioRecording = {
      capture: recorder,
      trackId: target.id,
      trackName: target.name,
      startBeat: captureWindow.captureStartBeat,
    };
    updateAudioRecordUi(true);
    try {
      const result = await recorder.record({
        durationMs: fixedWindow ? captureWindow.durationSec * 1000 : null,
        audioInput: settings,
        monitor,
        onStarted: async () => {
          if (!engine.playing) await engine.play();
        },
      });
      if (engine.playing) engine.pause();
      const extension = result.format === "pcm-float32-wav"
        ? "wav"
        : result.blob.type.includes("ogg") ? "ogg" : "webm";
      const capturedFile = await store.addFileFromBlob(result.blob, {
        name: `${target.name}_${new Date().toISOString().slice(11, 19).replaceAll(":", "-")}.${extension}`,
        source: "audio-recording",
      });
      store.project.audioInput = normalizeAudioInputSettings({
        ...audioInputSettings(),
        ...result.input,
        lastCaptureAt: new Date().toISOString(),
        lastCaptureFormat: result.format || result.blob.type,
        permission: "granted",
      });
      addClipToTrack(store, engine, {
        fileId: capturedFile.id,
        trackId: target.id,
        startBeat: audioRecording.startBeat,
      });
      notifySuccess(`音频已录入：${capturedFile.name}`);
    } catch (error) {
      if (engine.playing) engine.pause();
      notifyError(`音频录音失败：${error.message}`);
    } finally {
      audioRecording = null;
      updateAudioRecordUi(false);
    }
  }

  async function toggleAudioMonitor() {
    if (audioInputMonitor) {
      audioInputMonitor.stopMonitor();
      audioInputMonitor = null;
      updateAudioMonitorUi(false);
      return;
    }
    if (audioRecording) {
      notifyInfo("录音过程中请在录音前开启输入监听");
      return;
    }
    try {
      const monitor = new ExternalAudioCapture();
      const input = await monitor.startMonitor({ audioInput: audioInputSettings() });
      audioInputMonitor = monitor;
      store.project.audioInput = normalizeAudioInputSettings({
        ...audioInputSettings(),
        ...input,
        permission: "granted",
      });
      store.emit();
      updateAudioMonitorUi(true);
      notifyInfo("输入监听已开启，请注意避免麦克风回授");
    } catch (error) {
      notifyError(`输入监听失败：${error.message}`);
    }
  }

  async function measureExternalMidiLatency(track, stimulus) {
    const captureDurationMs = stimulus.endMs + 1200;
    const capture = new ExternalAudioCapture();
    let onTimer = null;
    let offTimer = null;
    try {
      const result = await capture.record({
        durationMs: captureDurationMs,
        audioInput: audioInputSettings(),
        onStarted: () => {
          onTimer = window.setTimeout(() => midiOutput.sendNoteOn(stimulus.pitch, stimulus.velocity, track.midiChannel || 0), stimulus.startMs);
          offTimer = window.setTimeout(() => midiOutput.sendNoteOff(stimulus.pitch, track.midiChannel || 0), stimulus.endMs);
        },
      });
      const ctx = await engine.ensureCtx();
      const audioBuffer = await ctx.decodeAudioData(await result.blob.arrayBuffer());
      const left = audioBuffer.getChannelData(0);
      const right = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : left;
      const mono = new Float32Array(Math.max(left.length, right.length));
      for (let index = 0; index < mono.length; index++) mono[index] = ((left[index] || 0) + (right[index] || 0)) * 0.5;
      const onset = detectAudioOnset(mono, audioBuffer.sampleRate);
      const measured = estimateRoundtripLatencyMs({ onsetMs: onset?.onsetMs, stimulusMs: stimulus.startMs });
      if (measured == null) throw new Error("未检测到返回音频起音，请检查音频回路和输入设备");
      return {
        latencyMs: measured,
        onsetMs: onset.onsetMs,
        stimulusMs: stimulus.startMs,
        sampleRate: audioBuffer.sampleRate,
        measuredAt: new Date().toISOString(),
        input: result.input,
      };
    } finally {
      if (onTimer) window.clearTimeout(onTimer);
      if (offTimer) window.clearTimeout(offTimer);
    }
  }

  async function calibrateExternalMidiLatency() {
    const midiTrack = selectedMidiTrack();
    if (!midiTrack || midiTrack.instrumentConfig?.type !== "external-midi") {
      notifyInfo("请先选中使用外部 MIDI 音源的 MIDI 音轨");
      return;
    }
    const output = midiOutput.selectedOutput();
    if (!output) {
      notifyInfo("请先在顶部选择 MIDI 输出设备");
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      notifyError("当前浏览器不支持音频输入采集");
      return;
    }
    const runCount = Math.max(1, Math.min(8, Math.round(Number(midiCalibrationRunsInput.value) || 3)));
    midiCalibrationButton.disabled = true;
    midiCaptureStatus.textContent = "校准中…";
    const measurements = [];
    const failures = [];
    try {
      for (let index = 0; index < runCount; index++) {
        try {
          const measurement = await measureExternalMidiLatency(midiTrack, buildCalibrationStimulus({ leadMs: 250 + index * 20 }));
          measurements.push(measurement);
          midiCaptureStatus.textContent = `校准中… ${measurements.length}/${runCount}`;
        } catch (error) {
          failures.push(error.message);
        }
      }
      const summary = summarizeRoundtripMeasurements(measurements);
      if (!summary.accepted.length || !Number.isFinite(summary.medianMs)) throw new Error(failures[0] || "没有得到有效测量结果");
      let history = midiCalibrationSettings().latencyMeasurements;
      for (const measurement of measurements) history = appendRoundtripMeasurement(history, measurement);
      store.project.midiSync = normalizeMidiSync({
        ...midiCalibrationSettings(),
        outputLatencyMs: summary.medianMs,
        roundtripLatencyMs: summary.medianMs,
        lastMeasuredAt: new Date().toISOString(),
        latencyMeasurements: history,
      });
      const measuredInput = measurements.find((measurement) => measurement.input)?.input;
      if (measuredInput) {
        store.project.audioInput = normalizeAudioInputSettings({
          ...audioInputSettings(),
          ...measuredInput,
          lastCaptureAt: new Date().toISOString(),
          lastCaptureFormat: "calibrated-float32-wav",
          permission: "granted",
        });
      }
      store.emit();
      notifySuccess(`MIDI 往返延迟已测量：${summary.accepted.length}/${measurements.length} 次有效，中值 ${Math.round(summary.medianMs)} ms`);
      if (summary.rejected || failures.length) notifyInfo(`已剔除 ${summary.rejected + failures.length} 次异常测量`);
    } catch (err) {
      notifyError(`MIDI 延迟校准失败：${err.message}`);
    } finally {
      midiCalibrationButton.disabled = false;
      midiCaptureStatus.textContent = "未采集";
      updateMidiCalibrationStatus();
    }
  }

  window.addEventListener("keydown", (event) => {
    if (!midiRecording || event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
    if (event.target?.closest?.("input, textarea, select, button")) return;
    const pitch = keyboardPitchMap[event.key.toLowerCase()];
    if (!Number.isFinite(pitch)) return;
    event.preventDefault();
    keyboardNotes.set(event.key.toLowerCase(), pitch);
    recordNoteOn(pitch, 0.8);
  });

  window.addEventListener("keyup", (event) => {
    const pitch = keyboardNotes.get(event.key.toLowerCase());
    if (!Number.isFinite(pitch)) return;
    keyboardNotes.delete(event.key.toLowerCase());
    recordNoteOff(pitch);
  });

  function setMixerOpen(open) {
    mixerOpen = Boolean(open);
    mixerView.hidden = !mixerOpen;
    dawPanel.classList.toggle("mixer-open", mixerOpen);
    mixerOpenButton.classList.toggle("active", mixerOpen);
    mixerOpenButton.setAttribute("aria-pressed", String(mixerOpen));
    if (mixerOpen) renderMixerView(store.project);
  }

  function setClipBankOpen(open) {
    clipBankOpen = Boolean(open);
    clipBank.hidden = !clipBankOpen;
    dawPanel.classList.toggle("clip-bank-open", clipBankOpen);
    clipBankButton.classList.toggle("active", clipBankOpen);
    clipBankButton.setAttribute("aria-pressed", String(clipBankOpen));
  }

  function updateContextToolbar() {
    if (!selectionTools) return;
    const selectedIds = store.project.selectedClipIds || [];
    const hasClip = Boolean(store.project.selectedClipId);
    if (engine.previewClipId && engine.previewClipId !== store.project.selectedClipId) {
      engine.stopPreview({ notify: false });
    }
    const hasPair = selectedIds.length === 2;
    selectionTools.dataset.context = hasPair ? "multi" : hasClip ? "clip" : "none";
    const setDisabled = (id, disabled) => {
      const button = document.getElementById(id);
      if (button) button.disabled = disabled;
    };
    setDisabled("btn-split", !hasClip);
    setDisabled("btn-trim-start", !hasClip);
    setDisabled("btn-duplicate-clip", !hasClip);
    setDisabled("btn-loop-clip", !hasClip);
    setDisabled("btn-crossfade", !hasPair);
    setDisabled("btn-delete-clip", !hasClip && !selectedIds.length);
    setDisabled("btn-render-clip", !hasClip);
    const selectedTrack = store.project.tracks.find((track) => track.id === store.project.selectedTrackId);
    setDisabled("btn-export-stem", !selectedTrack || selectedTrack.kind === "bus");
    setDisabled("btn-export-all-stems", !(store.project.tracks || []).some((track) => track.kind !== "bus"));
    setDisabled("btn-export-queue", !(store.project.tracks || []).some((track) => track.kind !== "bus"));
    updateClipPreviewUi();
  }

  async function toggleTrackFreeze(trackId) {
    if (freezingTrackId === trackId) {
      freezeController?.abort();
      return;
    }
    const track = (store.project.tracks || []).find((item) => item.id === trackId);
    if (!track || track.kind === "bus" && track.freezeState?.status !== "frozen") {
      notifyInfo("总线暂不支持单轨冻结");
      return;
    }
    const wasPlaying = engine.playing;
    let freezeProject = store.project;
    if (wasPlaying) engine.pause();
    freezingTrackId = trackId;
    freezeController = new AbortController();
    render();
    try {
      if (track.freezeState?.status === "frozen") {
        await unfreezeTrack(store, { trackId, onCommitted: project => { freezeProject = project; } });
        notifySuccess(`已解冻音轨：${track.name}`);
      } else {
        const result = await freezeTrack(store, engine, {
          trackId,
          signal: freezeController.signal,
          onProgress: ({ progress, phase, detail }) => {
            const button = headersEl.querySelector(`[data-freeze-track="${trackId}"]`);
            if (button) {
              button.textContent = phase === "finalize" ? "已冻结" : `冻结 ${Math.round(Number(progress || 0) * 100)}%`;
              button.title = detail || "正在冻结音轨";
            }
          },
        });
        notifySuccess(`已冻结音轨：${result.name}`);
      }
    } catch (error) {
      if (error?.name === "AbortError") notifyInfo("已取消冻结，工程未改变");
      else notifyError(`${track.freezeState?.status === "frozen" ? "解冻" : "冻结"}失败：${error.message}`);
    } finally {
      freezingTrackId = "";
      freezeController = null;
      render();
      if (wasPlaying && store.project === freezeProject && !store.projectImportActive && !engine.playing) {
        try { await engine.play(); } catch (error) { notifyError(`恢复播放失败：${error.message}`); }
      }
    }
  }

  function updateClipPreviewUi(next = {}) {
    clipPreviewState = { ...clipPreviewState, ...next };
    const hasClip = Boolean(store.project.selectedClipId);
    const selected = hasClip ? store.findClip(store.project.selectedClipId) : null;
    const midiClip = isMidiFile(store.getFile(selected?.clip?.fileId));
    const busy = ["loading", "playing", "rendering"].includes(clipPreviewState.state);
    if (previewOriginalButton) previewOriginalButton.disabled = !hasClip || midiClip || busy;
    if (previewProcessedButton) previewProcessedButton.disabled = !hasClip || midiClip || busy;
    if (previewStopButton) previewStopButton.hidden = !["loading", "playing"].includes(clipPreviewState.state);
    if (previewStatus) {
      previewStatus.dataset.state = clipPreviewState.state;
      previewStatus.dataset.mode = clipPreviewState.mode || "";
      previewStatus.textContent = hasClip
        ? midiClip ? "MIDI 片段请使用 MIDI 音轨与钢琴卷帘窗，不走音频预览"
          : (clipPreviewState.message || "选择原音或处理后版本")
        : "选择片段后可预览";
    }
  }

  function mixPlanValue(change, side) {
    const value = change?.[side] || {};
    if (change?.type === "set_track_volume") return `音量 ${(Number(value.volume) * 100).toFixed(1)}%`;
    if (change?.type === "set_master_limiter") {
      return `${value.enabled ? "Limiter 开启" : "Limiter 关闭"} · 天花板 ${value.ceilingDb == null ? "未设" : `${Number(value.ceilingDb).toFixed(1)} dB`}`;
    }
    return JSON.stringify(value);
  }

  function renderMixPlanPanel() {
    if (!mixPlanPanel) return;
    mixPlanToggleButton?.classList.toggle("active", mixPlanState.open);
    mixPlanToggleButton?.setAttribute("aria-pressed", String(mixPlanState.open));
    mixPlanPanel.hidden = !mixPlanState.open;
    if (!mixPlanState.open) return;

    const plan = mixPlanState.plan;
    const stale = Boolean(plan && mixPlanState.revision !== store.getRevision() && !mixPlanState.wasApplied);
    if (mixPlanSummary) {
      mixPlanSummary.textContent = stale
        ? "工程已变化，请重新生成方案"
        : (plan?.summary || "根据当前工程生成可审阅方案");
    }
    if (mixPlanOptions) {
      mixPlanOptions.innerHTML = mixPlanState.options?.plans?.length
        ? mixPlanState.options.plans.map((candidate) => `<button type="button" class="mix-plan-option${candidate.profile === plan?.profile ? " active" : ""}" data-mix-plan-profile="${escapeHtml(candidate.profile)}"><strong>${escapeHtml(`${candidate.rank}. ${candidate.profileName}`)}</strong><span>${escapeHtml(candidate.summary || "")}</span></button>`).join("")
        : "";
    }
    if (mixPlanChanges) {
      mixPlanChanges.innerHTML = plan?.changes?.length
        ? plan.changes.map((change) => `<div class="mix-plan-change"><strong>${escapeHtml(change.targetName || change.targetId || "目标")}</strong><span class="before">${escapeHtml(mixPlanValue(change, "before"))}</span><span class="after">${escapeHtml(mixPlanValue(change, "after"))} · ${escapeHtml(change.reason || "")}</span></div>`).join("")
        : `<div class="mix-plan-change"><strong>无需自动调整</strong><span class="before">当前工程</span><span class="after">可直接试听或导出</span></div>`;
    }
    if (mixPlanRecommendations) {
      const recommendations = plan?.recommendations || [];
      mixPlanRecommendations.innerHTML = recommendations.length
        ? recommendations.map((item) => `<div class="mix-plan-recommendation"><strong>${escapeHtml(item.priority === "high" ? "优先" : "建议")} · ${escapeHtml(item.target || "目标")}</strong><span>${escapeHtml(item.action || "")}</span><small>${escapeHtml(item.reason || "")}</small></div>`).join("")
        : "";
    }
    const hasPlan = Boolean(plan);
    const hasChanges = Boolean(plan?.changes?.length);
    if (buildMixPlanButton) buildMixPlanButton.disabled = mixPlanState.busy;
    if (applyMixPlanButton) applyMixPlanButton.disabled = !hasPlan || !hasChanges || stale || mixPlanState.wasApplied || mixPlanState.busy;
    if (previewMixOriginalButton) previewMixOriginalButton.disabled = !hasPlan || mixPlanState.busy;
    if (previewMixProposedButton) previewMixProposedButton.disabled = !hasPlan || !hasChanges || stale || mixPlanState.wasApplied || mixPlanState.busy;
    if (previewMixAppliedButton) previewMixAppliedButton.disabled = !mixPlanState.wasApplied || mixPlanState.busy;
    if (stopMixPreviewButton) stopMixPreviewButton.disabled = !["loading", "playing"].includes(clipPreviewState.state) || !String(clipPreviewState.mode).startsWith("mix-");
    if (mixPlanDiff) {
      const original = mixPlanState.original?.analysis;
      const proposed = mixPlanState.proposed?.analysis;
      const applied = mixPlanState.applied?.analysis;
      const compare = proposed || applied;
      if (mixPlanState.difference) {
        const difference = mixPlanState.difference;
        mixPlanDiff.textContent = `本地音频差异验证：${difference.changed ? "已发生可测变化" : "未检测到可测变化"} · 平均差异 ${Number(difference.meanAbsDifference).toFixed(6)} · 最大差异 ${Number(difference.maxAbsDifference).toFixed(6)} · ${difference.comparedSamples} 个采样点`;
      } else if (original?.lufsIntegrated != null && compare?.lufsIntegrated != null) {
        const lufsDelta = Number(compare.lufsIntegrated) - Number(original.lufsIntegrated);
        const peakDelta = Number(compare.truePeakDb) - Number(original.truePeakDb);
        mixPlanDiff.textContent = `原始 LUFS ${Number(original.lufsIntegrated).toFixed(1)} · 方案/执行后 ${Number(compare.lufsIntegrated).toFixed(1)}（${lufsDelta >= 0 ? "+" : ""}${lufsDelta.toFixed(1)}） · True Peak ${peakDelta >= 0 ? "+" : ""}${peakDelta.toFixed(1)} dB`;
      } else if (plan) {
        mixPlanDiff.textContent = "生成原始与方案版本后显示 LUFS / True Peak 差异；试听时会自动匹配响度。";
      } else {
        mixPlanDiff.textContent = "";
      }
    }
  }

  async function previewMixVariant(kind) {
    const plan = mixPlanState.plan;
    if (!plan) return notifyInfo("请先生成混音方案");
    if (kind === "proposed" && (!plan.changes.length || mixPlanState.wasApplied)) return notifyInfo("当前没有可试听的未应用方案");
    mixPlanState.busy = true;
    renderMixPlanPanel();
    try {
      let result = mixPlanState[kind];
      if (!result) {
        const project = kind === "proposed"
          ? applyMixPlanToProject(store.project, plan)
          : store.project;
        result = await engine.renderProjectSnapshot(project);
      mixPlanState[kind] = result;
      }
      if (kind !== "original" && mixPlanState.original) {
        mixPlanState.difference = await engine.compareRenderedBlobs(mixPlanState.original.blob, result.blob);
      }
      await engine.previewRenderedBlob(result.blob, {
        mode: `mix-${kind}`,
        message: kind === "original" ? "正在播放原始混音" : kind === "proposed" ? "正在播放方案预览" : "正在播放执行后混音",
        referenceAnalysis: mixPlanState.original?.analysis,
        analysis: result.analysis,
      });
      if (mixPlanPreviewStatus) mixPlanPreviewStatus.textContent = kind === "original" ? "原始混音" : kind === "proposed" ? "方案预览" : "执行后混音";
    } catch (error) {
      if (mixPlanPreviewStatus) mixPlanPreviewStatus.textContent = `试听失败：${error.message}`;
      notifyError(`混音版本试听失败：${error.message}`);
    } finally {
      mixPlanState.busy = false;
      renderMixPlanPanel();
    }
  }

  function setMixPlanOpen(open) {
    mixPlanState.open = Boolean(open);
    renderMixPlanPanel();
  }

  function mixerTrackType(track) {
    if (track.kind === "bus") return "BUS";
    if (track.kind === "midi") return "MIDI";
    return "AUDIO";
  }

  function mixerEffectButtons(track) {
    const effects = (track.effects || []).map((fx) => normalizeEffectInstance(fx));
    const buttons = effects.length
      ? effects.map((fx) => `<button type="button" class="mixer-fx" data-mixer-open-effect="${fx.id}" data-mixer-track="${track.id}" title="打开 ${escapeHtml(fx.name || fx.type || "效果器")}">${escapeHtml(fx.name || fx.type || "效果器")}</button>`).join("")
      : '<span class="mixer-empty">暂无插件</span>';
    return `${buttons}<button type="button" class="mixer-fx-add" data-mixer-add-fx="eq" data-mixer-track="${track.id}" title="添加 EQ">+ EQ</button><button type="button" class="mixer-fx-add" data-mixer-add-fx="compressor" data-mixer-track="${track.id}" title="添加压缩器">+ COMP</button><select class="mixer-fx-add-select" data-mixer-add-plugin data-mixer-track="${track.id}" aria-label="${escapeHtml(track.name)}添加效果器"><option value="">添加效果器</option>${effectOptionsHtml()}</select>`;
  }

  function mixerSendControls(track, returns) {
    if (track.kind === "return") return "";
    return returns.map((returnTrack) => `
      <label class="mixer-send">
        <span>${escapeHtml(returnTrack.name)}</span>
        <input type="range" min="0" max="1" step="0.01" data-mixer-send="${track.id}" data-mixer-return="${returnTrack.id}" value="${track.sends?.[returnTrack.id] || 0}" aria-label="${escapeHtml(track.name)}发送到${escapeHtml(returnTrack.name)}" />
      </label>
    `).join("");
  }

  function mixerSidechainControl(track, project) {
    const sources = project.tracks.filter((item) => item.id !== track.id);
    const sidechain = track.sidechain || {};
    const selectedSources = Array.isArray(sidechain.sources) && sidechain.sources.length
      ? sidechain.sources
      : sidechain.sourceTrackId ? [{ trackId: sidechain.sourceTrackId, weight: 1 }] : [];
    const eq = sidechain.eq || {};
    const nativeEffects = (track.effects || []).map((effect) => normalizeEffectInstance(effect))
      .filter((effect) => !effect.bypass && effect.provider !== "builtin");
    const pluginAuxTargets = track.kind === "audio"
      ? nativeEffects.filter((effect) => getPluginSidechainCapability(effect).renderReady)
      : [];
    const pluginAuxReady = pluginAuxTargets.length > 0;
    const selectedTargetId = pluginAuxTargets.some((effect) => effect.id === sidechain.targetEffectId)
      ? sidechain.targetEffectId
      : pluginAuxTargets[0]?.id || "";
    const auxSelected = sidechain.mode === "plugin-aux";
    return `
      <div class="mixer-sidechain">
        <div class="mixer-sidechain-head">
          <span>侧链源</span>
          <label class="mixer-inline-toggle">启用 <input type="checkbox" data-mixer-sidechain-enabled="${track.id}" ${sidechain.enabled ? "checked" : ""} aria-label="${escapeHtml(track.name)}启用侧链" /></label>
        </div>
        <div class="mixer-sidechain-sources">
          ${sources.map((source) => {
            const selected = selectedSources.find((item) => item.trackId === source.id);
            return `<label class="mixer-sidechain-source"><input type="checkbox" data-mixer-sidechain-source="${track.id}" data-mixer-sidechain-source-id="${source.id}" ${selected ? "checked" : ""} aria-label="${escapeHtml(track.name)}侧链源${escapeHtml(source.name)}" /><span>${escapeHtml(source.name)}${source.kind === "bus" ? " · Bus" : ""}</span><input type="range" min="0" max="1" step="0.01" data-mixer-sidechain-weight="${track.id}" data-mixer-sidechain-source-id="${source.id}" value="${selected?.weight ?? 1}" aria-label="${escapeHtml(source.name)}侧链权重" /></label>`;
          }).join("") || '<span class="mixer-empty">暂无可用源轨</span>'}
        </div>
        <label>取样
          <select data-mixer-sidechain-mode="${track.id}" aria-label="${escapeHtml(track.name)}侧链取样位置">
            <option value="post-fader" ${sidechain.sourceMode !== "pre-fader" ? "selected" : ""}>后推子</option>
            <option value="pre-fader" ${sidechain.sourceMode === "pre-fader" ? "selected" : ""}>预推子</option>
          </select>
        </label>
        <label>处理
          <select data-mixer-sidechain-processing="${track.id}" aria-label="${escapeHtml(track.name)}侧链处理方式">
            <option value="ducking" ${!auxSelected ? "selected" : ""}>通用 Ducking</option>
            <option value="plugin-aux" ${auxSelected ? "selected" : ""} ${pluginAuxReady ? "" : "disabled"}>插件 Aux</option>
          </select>
        </label>
        ${pluginAuxReady ? `<label>目标插件
          <select data-mixer-sidechain-target="${track.id}" aria-label="${escapeHtml(track.name)}侧链目标插件">
            ${pluginAuxTargets.map((effect) => `<option value="${effect.id}" ${effect.id === selectedTargetId ? "selected" : ""}>${escapeHtml(effect.name || effect.pluginId || "插件")}</option>`).join("")}
          </select>
        </label>` : ""}
        <label class="mixer-sidechain-eq">侧链 EQ
          <span><input type="checkbox" data-mixer-sidechain-eq="${track.id}" ${eq.enabled ? "checked" : ""} aria-label="${escapeHtml(track.name)}启用侧链 EQ" /> 启用</span>
          <span>低切 <input type="number" min="20" max="19990" step="10" data-mixer-sidechain-low-cut="${track.id}" value="${eq.lowCutHz ?? 20}" aria-label="${escapeHtml(track.name)}侧链低切" /></span>
          <span>高切 <input type="number" min="30" max="20000" step="10" data-mixer-sidechain-high-cut="${track.id}" value="${eq.highCutHz ?? 20000}" aria-label="${escapeHtml(track.name)}侧链高切" /></span>
        </label>
        <label>强度
          <input type="range" min="0" max="1" step="0.01" data-mixer-sidechain-amount="${track.id}" value="${sidechain.amount ?? 0.55}" aria-label="${escapeHtml(track.name)}侧链强度" />
        </label>
        <label>启动
          <input type="range" min="0.001" max="1" step="0.001" data-mixer-sidechain-attack="${track.id}" value="${sidechain.attack ?? 0.01}" aria-label="${escapeHtml(track.name)}侧链启动" />
        </label>
        <label>释放
          <input type="range" min="0.01" max="2" step="0.01" data-mixer-sidechain-release="${track.id}" value="${sidechain.release ?? 0.18}" aria-label="${escapeHtml(track.name)}侧链释放" />
        </label>
      </div>
    `;
  }

  function renderMixerView(project) {
    if (!mixerOpen) return;
    const buses = project.tracks.filter((track) => track.kind === "bus");
    const returns = project.returns || [];
    mixerSummary.textContent = `${project.tracks.length} 条轨道 · ${buses.length} 条总线 · ${returns.length} 条 Return · 主输出`;
    mixerChannels.innerHTML = project.tracks.map((track) => `
      <article class="mixer-channel ${track.kind === "bus" ? "is-bus" : ""} ${project.selectedTrackId === track.id ? "selected" : ""}" data-mixer-channel="${track.id}">
        <header class="mixer-channel-head">
          <span class="mixer-type">${mixerTrackType(track)}</span>
          <button type="button" class="mixer-track-name" data-mixer-select="${track.id}" title="选中 ${escapeHtml(track.name)}">${escapeHtml(track.name)}</button>
          <span class="mixer-route-label">${buses.find((bus) => bus.id === track.busId)?.name || "主输出"}</span>
        </header>
        <div class="mixer-fx-list">${mixerEffectButtons(track)}</div>
        <div class="mixer-route">
          <label>路由 <select data-mixer-bus="${track.id}" aria-label="${escapeHtml(track.name)}路由"><option value="">主输出</option>${busRouteOptions(track, buses).map((bus) => `<option value="${bus.id}" ${track.busId === bus.id ? "selected" : ""}>${escapeHtml(bus.name)}</option>`).join("")}</select></label>
        </div>
        <div class="mixer-send-list">${mixerSendControls(track, returns)}</div>
        ${mixerSidechainControl(track, project)}
        <div class="mixer-meter-wrap">
          <span class="mixer-meter-scale">0</span>
          <div class="mixer-meter" data-mixer-meter="${track.id}"><span class="mixer-meter-fill"></span></div>
          <span class="mixer-meter-scale">-∞</span>
        </div>
        <div class="mixer-fader-wrap">
          <output data-mixer-volume-readout="${track.id}">${Math.round((track.volume || 0) * 100)}%</output>
          <input class="mixer-fader" type="range" min="0" max="1" step="0.01" data-mixer-volume="${track.id}" value="${track.volume}" aria-label="${escapeHtml(track.name)}音量" />
        </div>
        <label class="mixer-pan">声像 <input type="range" min="-1" max="1" step="0.01" data-mixer-pan="${track.id}" value="${track.pan}" aria-label="${escapeHtml(track.name)}声像" /></label>
        <div class="mixer-channel-actions">
          <button type="button" data-mixer-mute="${track.id}" class="${track.mute ? "active" : ""}" title="静音">M</button>
          <button type="button" data-mixer-solo="${track.id}" class="${track.solo ? "active" : ""}" title="独奏">S</button>
          <button type="button" data-mixer-select="${track.id}" title="在编曲视图中选中">选中</button>
        </div>
      </article>
    `).join("") + returns.map((returnTrack) => `
      <article class="mixer-channel is-return" data-mixer-channel="${returnTrack.id}">
        <header class="mixer-channel-head">
          <span class="mixer-type">RETURN</span>
          <strong class="mixer-track-name">${escapeHtml(returnTrack.name)}</strong>
          <span class="mixer-route-label">Return → 主输出</span>
        </header>
        <div class="mixer-fx-list">${mixerEffectButtons(returnTrack)}</div>
        <div class="mixer-route"><span class="mixer-route-fixed">所有发送 → ${escapeHtml(returnTrack.name)}</span></div>
        <div class="mixer-meter-wrap">
          <span class="mixer-meter-scale">0</span>
          <div class="mixer-meter" data-mixer-return-meter="${returnTrack.id}"><span class="mixer-meter-fill"></span></div>
          <span class="mixer-meter-scale">-∞</span>
        </div>
        <div class="mixer-fader-wrap">
          <output data-mixer-volume-readout="${returnTrack.id}">${Math.round((returnTrack.volume || 0) * 100)}%</output>
          <input class="mixer-fader" type="range" min="0" max="1" step="0.01" data-mixer-volume="${returnTrack.id}" value="${returnTrack.volume}" aria-label="${escapeHtml(returnTrack.name)}音量" />
        </div>
        <label class="mixer-pan">声像 <input type="range" min="-1" max="1" step="0.01" data-mixer-pan="${returnTrack.id}" value="${returnTrack.pan}" aria-label="${escapeHtml(returnTrack.name)}声像" /></label>
        <div class="mixer-channel-actions mixer-return-actions">
          <button type="button" data-mixer-mute="${returnTrack.id}" class="${returnTrack.mute ? "active" : ""}" title="静音">M</button>
          <button type="button" data-mixer-delete-return="${returnTrack.id}" title="删除 Return">删</button>
        </div>
      </article>
    `).join("") + `
      <article class="mixer-channel mixer-master ${project.master?.volume === 0 ? "muted" : ""}">
        <header class="mixer-channel-head">
          <span class="mixer-type">MASTER</span>
          <strong class="mixer-track-name">主输出</strong>
          <span class="mixer-route-label">最终输出</span>
        </header>
        <div class="mixer-fx-list"><span class="mixer-empty">Master 链</span></div>
        <div class="mixer-route"><span class="mixer-route-fixed">所有轨道 → 主输出</span></div>
        <div class="mixer-meter-wrap">
          <span class="mixer-meter-scale">0</span>
          <div class="mixer-meter master-mixer-meter" data-mixer-master-meter><span class="mixer-meter-fill"></span></div>
          <span class="mixer-meter-scale">-∞</span>
        </div>
        <div class="mixer-fader-wrap">
          <output data-mixer-master-readout>${Math.round((project.master?.volume ?? 0.9) * 100)}%</output>
          <input class="mixer-fader" type="range" min="0" max="1" step="0.01" data-mixer-master-volume value="${project.master?.volume ?? 0.9}" aria-label="主输出音量" />
        </div>
        <div class="mixer-master-note">WAV 导出与实时播放共用 Master</div>
        <div class="mixer-master-limiter">
          <label><input type="checkbox" data-mixer-master-limiter ${project.master?.limiterEnabled ? "checked" : ""} /> Limiter</label>
          <label>上限 <input type="range" min="-6" max="-0.01" step="0.01" data-mixer-master-ceiling value="${project.master?.limiterCeilingDb ?? -0.1}" aria-label="主输出 Limiter 上限" /></label>
          <label>释放 <input type="range" min="0.01" max="1" step="0.01" data-mixer-master-release value="${project.master?.limiterRelease ?? 0.1}" aria-label="主输出 Limiter 释放" /></label>
        </div>
      </article>`;
  }

  function busRouteOptions(track, buses) {
    return buses.filter((bus) => bus.id !== track.id && !wouldCreateBusCycle(track, bus, buses));
  }

  function wouldCreateBusCycle(track, bus, buses) {
    const visited = new Set();
    let current = bus;
    while (current) {
      if (current.id === track.id || visited.has(current.id)) return true;
      visited.add(current.id);
      current = buses.find((item) => item.id === current.busId) || null;
    }
    return false;
  }

  function getEffectTrack(effectId = "") {
    if (effectId) {
      const mixTracks = [
        ...(store.project.tracks || []),
        ...(store.project.returns || []),
      ];
      return mixTracks.find((track) =>
        (track.effects || []).some((effect) => effect.id === effectId)
      ) || null;
    }
    const selectedClip = store.project.selectedClipId
      ? store.findClip(store.project.selectedClipId)
      : null;
    return selectedClip?.track
      || store.project.tracks.find((track) => track.id === store.project.selectedTrackId)
      || null;
  }

  function getPluginEditorContext() {
    if (!pluginEditorState) return null;
    const track = [
      ...(store.project.tracks || []),
      ...(store.project.returns || []),
    ].find((item) => item.id === pluginEditorState.trackId);
    const effect = track?.effects?.find((item) => item.id === pluginEditorState.effectId);
    return track && effect ? { track, effect: normalizeEffectInstance(effect) } : null;
  }

  function stopNativeGuiSync({ state = "idle", error = "" } = {}) {
    const effectId = nativeGuiEffectId;
    if (nativeGuiSyncTimer) window.clearInterval(nativeGuiSyncTimer);
    nativeGuiSyncTimer = 0;
    nativeGuiEffectId = "";
    nativeGuiPendingParams.clear();
    nativeGuiObservedParams.clear();
    window.clearTimeout(nativeGuiParamTimer);
    nativeGuiRuntime = {
      effectId: state === "idle" ? "" : effectId,
      state,
      error,
      lastSyncAt: nativeGuiRuntime.lastSyncAt || 0,
    };
  }

  function startNativeGuiSync(effectId) {
    nativeGuiEffectId = effectId || "";
    nativeGuiRuntime = { effectId: nativeGuiEffectId, state: "connecting", error: "", lastSyncAt: 0 };
    if (nativeGuiSyncTimer) window.clearInterval(nativeGuiSyncTimer);
    nativeGuiSyncTimer = window.setInterval(() => void syncNativeGuiParameters(), 220);
    void syncNativeGuiParameters();
  }

  async function syncNativeGuiParameters() {
    if (!nativeGuiEffectId || nativeGuiSyncBusy) return;
    nativeGuiSyncBusy = true;
    try {
      const state = await getNativePluginGuiState();
      if (!state.open || state.effectId !== nativeGuiEffectId) {
        stopNativeGuiSync({
          state: state.open ? "conflict" : "closed",
          error: state.open ? "原生界面当前绑定了另一个效果器" : "原生界面已关闭",
        });
        if (pluginEditorState) renderPluginEditor();
        return;
      }
      nativeGuiObservedParams.clear();
      for (const [paramId, value] of Object.entries(state.parameters || {})) {
        const numeric = Number(value);
        if (Number.isFinite(numeric)) nativeGuiObservedParams.set(String(paramId), numeric);
      }
      const wasNativeGuiConnected = nativeGuiRuntime.state === "connected";
      nativeGuiRuntime = {
        ...nativeGuiRuntime,
        effectId: nativeGuiEffectId,
        state: "connected",
        error: "",
        lastSyncAt: Date.now(),
        nativeSessionId: String(state.nativeSessionId || ""),
        processId: Number(state.processId) || 0,
      };
      if (nativeGuiEffectId.startsWith("instrument:")) {
        const trackId = nativeGuiEffectId.slice("instrument:".length);
        const track = store.project.tracks.find((item) => item.id === trackId && item.kind === "midi");
        const config = track?.instrumentConfig;
        const definition = config?.pluginId ? getInstrumentDefinition(config.pluginId) : null;
        if (!track || config?.type !== "native-au-instrument") return;
        const knownIds = new Set((definition?.params || []).map((param) => String(param.id)));
        const changed = Object.entries(state.parameters || {}).filter(([paramId, value]) => {
          if (knownIds.size && !knownIds.has(String(paramId))) return false;
          const next = Number(value);
          const previous = Number(config.params?.[paramId]);
          return Number.isFinite(next) && (!Number.isFinite(previous) || Math.abs(next - previous) > 0.000001);
        });
        if (changed.length) {
          config.params = { ...(config.params || {}) };
          for (const [paramId, value] of changed) config.params[paramId] = Number(value);
          store.emit({ history: false });
        }
        return;
      }
      const context = getPluginEditorContext();
      if (!context || context.effect.id !== nativeGuiEffectId) return;
      if (!wasNativeGuiConnected && pluginEditorState && !isPluginValueEditing()) renderPluginEditor();
      const stored = context.track.effects.find((effect) => effect.id === nativeGuiEffectId);
      if (!stored) return;
      const definition = getEffectDefinition(stored.pluginId);
      const knownIds = new Set((definition?.params || []).map((param) => String(param.id)));
      // VST3 factories may not expose parameter metadata until the editor has
      // instantiated them. Keep their native parameter IDs instead of
      // discarding real GUI edits before a later probe fills this list.
      const acceptsUnprobedVst3Params = stored.provider === "native:vst3" && knownIds.size === 0;
      const changed = Object.entries(state.parameters || {}).filter(([paramId, value]) => {
        if (!acceptsUnprobedVst3Params && !knownIds.has(String(paramId))) return false;
        if (!getPluginParameterCapability(stored, paramId).writable) return false;
        const next = Number(value);
        const previous = Number(stored.params?.[paramId]);
        return Number.isFinite(next) && (!Number.isFinite(previous) || Math.abs(next - previous) > 0.000001);
      });
      if (!changed.length) return;
      stored.params = { ...(stored.params || {}) };
      for (const [paramId, value] of changed) stored.params[paramId] = Number(value);
      store.emit({ history: false });
      for (const [paramId, value] of changed) {
        queueNativeRealtimeParameter(nativeGuiEffectId, paramId, value);
        queueTimelineRealtimeParameter(nativeGuiEffectId, paramId, value);
      }
      if (!isPluginValueEditing()) renderPluginEditor();
      if (!timelineRealtimeOwnsEffect(nativeGuiEffectId)) {
        notifyInfo("原生界面参数已同步，播放前处理将在重新播放时生效");
      }
    } catch (error) {
      const message = error?.message || String(error);
      stopNativeGuiSync({ state: "disconnected", error: message });
      if (pluginEditorState) renderPluginEditor();
    } finally {
      nativeGuiSyncBusy = false;
    }
  }

  function queueNativeGuiParameter(effectId, paramId, value) {
    if (!nativeGuiEffectId || effectId !== nativeGuiEffectId) return;
    const effect = getEffectTrack(effectId)?.effects?.find((item) => item.id === effectId);
    if (effect && !getPluginParameterCapability(effect, paramId).writable) return;
    const numeric = Number(value);
    if (Number.isFinite(numeric)) nativeGuiObservedParams.set(String(paramId), numeric);
    const params = nativeGuiPendingParams.get(effectId) || {};
    params[paramId] = numeric;
    nativeGuiPendingParams.set(effectId, params);
    window.clearTimeout(nativeGuiParamTimer);
    nativeGuiParamTimer = window.setTimeout(async () => {
      const pending = Array.from(nativeGuiPendingParams.entries());
      nativeGuiPendingParams.clear();
      try {
        for (const [pendingEffectId, pendingParams] of pending) {
          if (pendingEffectId === nativeGuiEffectId) await setNativePluginGuiParameters(pendingParams);
        }
      } catch (error) {
        nativeGuiRuntime = {
          ...nativeGuiRuntime,
          state: "disconnected",
          error: error.message,
        };
        notifyError(`同步原生界面参数失败：${error.message}`);
        if (pluginEditorState) renderPluginEditor();
      }
    }, 36);
  }

  function syncNativeGuiFromProject() {
    if (!nativeGuiEffectId || nativeGuiSyncBusy || !nativeGuiObservedParams.size) return;
    const context = getPluginEditorContext();
    if (!context || context.effect.id !== nativeGuiEffectId) return;
    for (const [paramId, remoteValue] of nativeGuiObservedParams.entries()) {
      const storedValue = Number(context.effect.params?.[paramId]);
      if (Number.isFinite(storedValue) && Math.abs(storedValue - remoteValue) > 0.000001) {
        queueNativeGuiParameter(nativeGuiEffectId, paramId, storedValue);
      }
    }
  }

  function openPluginEditor(effectId) {
    const track = getEffectTrack(effectId);
    const effect = track?.effects?.find((item) => item.id === effectId);
    if (!track || !effect) return notifyInfo("未找到包含该插件的混音通道");
    pluginEditorState = { trackId: track.id, effectId };
    renderPluginEditor();
    if (normalizeEffectInstance(effect).provider === "native:au") void refreshNativeRealtimeRouting();
    if (!pluginEditor.open) pluginEditor.showModal();
  }

  function closePluginEditor() {
    pluginEditorState = null;
    if (pluginEditor.open) pluginEditor.close();
  }

  async function requestNativeRealtime(route, options = {}) {
    const response = await fetch(`/api/audio-return-host/realtime${route}`, {
      method: options.method || "GET",
      headers: options.body ? { "Content-Type": "application/json" } : undefined,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "原生实时路由请求失败");
    return data;
  }

  function nativeRealtimeOwnsEffect(effectId) {
    return Boolean(nativeRealtimeState?.running && (nativeRealtimeState.effects || [])
      .some((item) => item.effectId === effectId));
  }

  function timelineRealtimeOwnsEffect(effectId) {
    return engine.getRealtimeAUBridgeConfigs().some((config) => {
      const plugins = Array.isArray(config?.plugins) && config.plugins.length
        ? config.plugins
        : (config?.plugin ? [config.plugin] : []);
      return plugins.some((plugin) => (plugin?.effectId || plugin?.pluginId || plugin?.id) === effectId);
    });
  }

  function scheduleRealtimeAURouteReconcile() {
    void engine.reconcileRealtimeAURoutes().catch((error) => {
      timelineRealtimeError = error?.message || String(error);
      if (pluginEditorState) renderPluginEditor();
    });
  }

  async function refreshNativeRealtimeRouting({ rerender = true } = {}) {
    if (nativeRealtimeLoading) return;
    nativeRealtimeLoading = true;
    nativeRealtimeError = "";
    if (rerender) renderPluginEditor();
    try {
      const [devices, state] = await Promise.all([
        requestNativeRealtime("/devices"),
        requestNativeRealtime("/state"),
      ]);
      nativeRealtimeDevices = Array.isArray(devices.devices) ? devices.devices : [];
      nativeRealtimeState = state.realtime || null;
      nativeRealtimeError = nativeRealtimeState?.running ? "" : String(nativeRealtimeState?.lastError || "");
      if (!nativeRealtimeInputDeviceId && nativeRealtimeState?.inputDeviceId) {
        nativeRealtimeInputDeviceId = nativeRealtimeState.inputDeviceId;
      }
      if (!nativeRealtimeOutputDeviceId) {
        nativeRealtimeOutputDeviceId = nativeRealtimeState?.outputDeviceId
          || nativeRealtimeDevices.find((item) => item.defaultOutput)?.id
          || "";
      }
    } catch (err) {
      nativeRealtimeError = err.message;
    } finally {
      nativeRealtimeLoading = false;
      if (rerender) renderPluginEditor();
    }
  }

  async function refreshPluginRuntimeState(fx) {
    const errors = [];
    if (["native:au", "native:vst3"].includes(fx.provider)) {
      try {
        const state = await getNativePluginGuiState();
        if (state.open && state.effectId === fx.id) {
          if (nativeGuiEffectId !== fx.id) startNativeGuiSync(fx.id);
          nativeGuiRuntime = {
            ...nativeGuiRuntime,
            effectId: fx.id,
            state: "connected",
            error: "",
            lastSyncAt: Date.now(),
          };
        } else if (nativeGuiEffectId === fx.id) {
          stopNativeGuiSync({
            state: state.open ? "conflict" : "closed",
            error: state.open ? "原生界面当前绑定了另一个效果器" : "原生界面已关闭",
          });
        }
      } catch (error) {
        const message = error?.message || String(error);
        errors.push(`原生界面：${message}`);
        if (nativeGuiEffectId === fx.id) stopNativeGuiSync({ state: "disconnected", error: message });
      }
      if (fx.provider === "native:au") await refreshNativeRealtimeRouting({ rerender: false });
      try {
        await engine.reconcileRealtimeAURoutes();
      } catch (error) {
        timelineRealtimeError = error?.message || String(error);
        errors.push(`时间线原生插件：${timelineRealtimeError}`);
      }
    }
    renderPluginEditor();
    if (errors.length) notifyError(`插件运行状态刷新完成，但有异常：${errors.join("；")}`);
    else notifySuccess("插件运行状态已刷新");
  }

  function nativeRealtimeRoutingHtml(fx) {
    if (fx.provider !== "native:au" || fx.audioReady === false) return "";
    const active = nativeRealtimeOwnsEffect(fx.id);
    const running = Boolean(nativeRealtimeState?.running);
    const inputDevices = nativeRealtimeDevices.filter((item) => Number(item.inputChannels) > 0);
    const outputDevices = nativeRealtimeDevices.filter((item) => Number(item.outputChannels) > 0);
    const hasVirtualInput = inputDevices.some((item) => item.loopbackEligible === true);
    const optionLabel = (device) => `${device.name || "音频设备"} · ${device.inputChannels || device.outputChannels}ch${device.virtual ? " · 虚拟" : ""}`;
    const inputOptions = inputDevices.map((device) => `<option value="${escapeHtml(device.id)}" ${device.id === nativeRealtimeInputDeviceId ? "selected" : ""}>${escapeHtml(optionLabel(device))}</option>`).join("");
    const outputOptions = outputDevices.map((device) => `<option value="${escapeHtml(device.id)}" ${device.id === nativeRealtimeOutputDeviceId ? "selected" : ""}>${escapeHtml(optionLabel(device))}</option>`).join("");
    const otherPluginRunning = running && !active;
    const latency = Number(nativeRealtimeState?.estimatedLatencyMs);
    const activeChainCount = Array.isArray(nativeRealtimeState?.effects)
      ? nativeRealtimeState.effects.length
      : 0;
    const routeStatus = active
      ? `运行中 · ${activeChainCount || 1} 个 AU · ${Number.isFinite(latency) ? `${latency.toFixed(1)}ms` : "延迟测量中"}`
      : otherPluginRunning
        ? "其他插件正在使用实时路由"
        : nativeRealtimeLoading
          ? "正在读取原生设备"
          : nativeRealtimeError
            ? "原生实时路由未连接"
            : "未启动";
    return `
      <section class="plugin-editor-section plugin-realtime-routing">
        <div class="plugin-editor-section-head">
          <div>
            <span class="plugin-editor-kicker">原生实时路由</span>
            <h3>实时 AU 链</h3>
          </div>
          <span class="muted">${escapeHtml(routeStatus)}</span>
        </div>
        <div class="plugin-realtime-grid">
          <label>输入
            <select data-editor-realtime-input ${running ? "disabled" : ""}>
              <option value="">选择输入设备</option>
              ${inputOptions}
            </select>
          </label>
          <label>输出
            <select data-editor-realtime-output ${running ? "disabled" : ""}>
              <option value="">选择输出设备</option>
              ${outputOptions}
            </select>
          </label>
        </div>
        <div class="plugin-realtime-actions">
          ${active
            ? `<button type="button" data-editor-realtime-stop="${fx.id}">停止实时路由</button>`
            : `<button type="button" data-editor-realtime-start="${fx.id}" ${nativeRealtimeLoading || otherPluginRunning || !nativeRealtimeInputDeviceId || !nativeRealtimeOutputDeviceId ? "disabled" : ""}>启动实时路由</button>`}
          <button type="button" data-editor-realtime-refresh="${fx.id}" ${nativeRealtimeLoading ? "disabled" : ""}>刷新设备</button>
        </div>
        ${!running && nativeRealtimeDevices.length && !hasVirtualInput
          ? `<small class="plugin-realtime-notice">未检测到虚拟回环输入；该模式只处理声卡或麦克风输入，不处理时间线音频。播放工程时会自动停止此路由。</small>`
          : ""}
        ${nativeRealtimeError ? `<small class="plugin-realtime-error">${escapeHtml(nativeRealtimeError)}</small>` : ""}
      </section>`;
  }

  async function startNativeRealtimeRoute(fx) {
    if (!nativeRealtimeInputDeviceId || !nativeRealtimeOutputDeviceId) {
      throw new Error("请选择实时输入和输出设备");
    }
    const track = getEffectTrack(fx.id);
    const realtimeCandidates = (track?.effects || [])
      .map((effect) => normalizeEffectInstance(effect))
      .filter((effect) => !effect.bypass && effect.provider === "native:au");
    if (!realtimeCandidates.length) throw new Error("该音轨没有可用的 AU 效果器");
    if (engine.playing) engine.pause();
    const data = await requestNativeRealtime("/start", {
      method: "POST",
      body: {
        inputDeviceId: nativeRealtimeInputDeviceId,
        outputDeviceId: nativeRealtimeOutputDeviceId,
        channelCount: 2,
        chain: realtimeCandidates.map(timelineRealtimePlugin),
      },
    });
    nativeRealtimeState = data.realtime || null;
    nativeRealtimeError = "";
  }

  async function stopNativeRealtimeRoute() {
    const data = await requestNativeRealtime("/stop", { method: "POST", body: {} });
    nativeRealtimeState = data.realtime || null;
    nativeRealtimeError = "";
  }

  engine.setBeforePlay(async () => {
    if (!nativeRealtimeState?.running) return;
    await stopNativeRealtimeRoute();
    if (pluginEditorState) renderPluginEditor();
    notifyInfo("已停止物理输入实时路由，切换到时间线播放");
  });

  function timelineRealtimePlugin(fx) {
    const plugin = normalizeEffectInstance(fx);
    return {
      effectId: plugin.id,
      pluginId: plugin.pluginId,
      name: plugin.name,
      provider: plugin.provider,
      format: plugin.format,
      componentType: plugin.componentType,
      componentSubType: plugin.componentSubType,
      componentManufacturer: plugin.componentManufacturer,
      params: plugin.params || {},
    };
  }

  function timelineRealtimeRoutingHtml(fx) {
    if (!["native:au", "native:vst3"].includes(fx.provider) || fx.audioReady === false) return "";
    const active = timelineRealtimeOwnsEffect(fx.id);
    const state = engine.getRealtimeAUBridgeState();
    const routeState = Object.values(state.routes || {}).find((route) =>
      Array.isArray(route?.effectIds) && route.effectIds.includes(fx.id)
    ) || state;
    const live = active && routeState.state === "running";
    const kind = fx.provider === "native:vst3" ? "VST3" : "AU";
    const stateLabel = live
      ? "运行中 · AudioWorklet"
      : active && routeState.state === "reconnecting"
        ? `重连中 · 第 ${routeState.reconnectAttempts || 1} 次`
        : active && routeState.state === "disconnected"
          ? "连接已断开"
          : active && routeState.state === "failed"
            ? "重连失败"
            : active
              ? "已配置，播放时接入"
              : "未启用";
    const diagnosticHtml = kind === "VST3" && active
      ? vst3RealtimeDiagnosticHtml(fx, routeState)
      : "";
    return `
      <section class="plugin-editor-section plugin-realtime-routing">
        <div class="plugin-editor-section-head">
          <div>
            <span class="plugin-editor-kicker">时间线播放图</span>
            <h3>实时 ${kind}</h3>
          </div>
          <span class="muted">${stateLabel}</span>
        </div>
        <p>${kind === "AU" ? "将当前混音通道上的 AU 效果链送入原生处理。" : "将当前混音通道上的 VST3 效果链送入本机持续 DSP 进程。"}时间线播放时可直接听到参数变化。${kind === "VST3" ? ` 当前使用“${vst3RealtimeProfile().label}”缓冲；桥接预缓冲约 ${Math.round(vst3BridgeLatencyMs())} ms（不含插件自身延迟和系统输出缓冲）。支持 mono/stereo insert，原生 Sidechain 暂时仍走离线渲染。` : " 当前使用 1024 帧 / 4 块稳定缓冲。"}</p>
        ${kind === "VST3" ? `<div class="plugin-realtime-actions">
          <label>延迟模式
            <select data-editor-vst3-latency-mode="${fx.id}">
              <option value="low" ${vst3RealtimeProfileKey === "low" ? "selected" : ""}>低延迟 · 256 / 2（约 ${Math.round(vst3BridgeLatencyMs(VST3_REALTIME_PROFILES.low))} ms）</option>
              <option value="balanced" ${vst3RealtimeProfileKey === "balanced" ? "selected" : ""}>平衡 · 512 / 3（约 ${Math.round(vst3BridgeLatencyMs(VST3_REALTIME_PROFILES.balanced))} ms）</option>
              <option value="stable" ${vst3RealtimeProfileKey === "stable" ? "selected" : ""}>稳定 · 1024 / 4（约 ${Math.round(vst3BridgeLatencyMs(VST3_REALTIME_PROFILES.stable))} ms）</option>
            </select>
          </label>
        </div>` : ""}
        <div class="plugin-realtime-actions">
          ${active
            ? `<button type="button" data-editor-timeline-realtime-stop="${fx.id}">停用时间线实时 ${kind}</button>`
            : `<button type="button" data-editor-timeline-realtime-start="${fx.id}">启用时间线实时 ${kind}</button>`}
        </div>
        ${diagnosticHtml}
        ${timelineRealtimeError ? `<small class="plugin-realtime-error">${escapeHtml(timelineRealtimeError)}</small>` : ""}
      </section>`;
  }

  function vst3RealtimeDiagnosticHtml(fx, routeState) {
    const process = (routeState.nativeProcesses || []).find((item) => item?.effectId === fx.id)
      || (routeState.nativeProcesses || [])[0]
      || {};
    const gui = nativeGuiRuntime.effectId === fx.id ? nativeGuiRuntime : {};
    const dspPid = Number(process.processId) || 0;
    const guiPid = Number(gui.processId) || 0;
    const ownership = dspPid && guiPid
      ? (dspPid === guiPid ? "单实例" : "双实例（当前基线）")
      : "等待 GUI 对照";
    const shortId = (value) => String(value || "").slice(0, 8) || "—";
    const persistence = routeState.nativePersistentSessions ? "持久会话开启" : "持久会话关闭";
    const reused = process.reused === true ? "已复用" : "新建";
    return `<small class="plugin-realtime-diagnostic">诊断 · ${Math.round(Number(engine.ctx?.sampleRate) || 0) || "待播放"} Hz · ${Number(routeState.blockFrames) || vst3RealtimeProfile().blockFrames} frames · 输入/输出 ${Number(routeState.inputBlocks) || 0}/${Number(routeState.outputBlocks) || 0} 块 · 队列 ${Number(routeState.queuedBlocks) || 0} · 处理中 ${Number(routeState.inFlight) || 0} · 丢块 ${Number(routeState.droppedBlocks) || 0} · 欠载 ${Number(routeState.underrunFrames) || 0} 帧<br>实例 · DSP ${escapeHtml(shortId(routeState.nativeSessionId))} / PID ${dspPid || "—"} · GUI ${escapeHtml(shortId(gui.nativeSessionId))} / PID ${guiPid || "—"} · 路由代次 ${Number(routeState.nativeRouteGeneration) || "—"} · ${ownership}<br>3B · ${persistence} · ${reused}</small>`;
  }

  async function startTimelineRealtimeRoute(fx) {
    timelineRealtimeError = "";
    const track = getEffectTrack(fx.id);
    if (!track) throw new Error("未找到该原生插件所在音轨");
    const provider = fx.provider;
    const kind = provider === "native:vst3" ? "VST3" : "AU";
    const realtimeCandidates = (track.effects || [])
      .map((effect) => normalizeEffectInstance(effect))
      .filter((effect) => !effect.bypass && effect.provider === provider);
    if (!realtimeCandidates.length) throw new Error(`该音轨没有可用的 ${kind} 效果器`);
    const realtimePlugins = realtimeCandidates.map(timelineRealtimePlugin);
    const wantsNativeSidechain = track.sidechain?.enabled && track.sidechain?.mode === "plugin-aux";
    const sidechainTargetId = String(track.sidechain?.targetEffectId || "");
    const sidechainTarget = wantsNativeSidechain
      ? realtimeCandidates.find((effect) => effect.id === sidechainTargetId)
      : null;
    if (wantsNativeSidechain && provider === "native:vst3") {
      throw new Error("VST3 时间线实时链暂不支持原生 Sidechain；请使用离线渲染或 AU 实时链");
    }
    if (wantsNativeSidechain && !sidechainTarget) {
      throw new Error("请选择效果链中已通过实时 Aux 验证的目标 AU");
    }
    if (wantsNativeSidechain && sidechainTarget.sidechainCapability?.realtimeReady !== true) {
      throw new Error("该 AU 尚未完成实时 Aux 输入验证，当前只能使用内置 ducking 或离线 Sidechain");
    }
    await engine.configureRealtimeAUBridge(timelineRealtimePlugin(fx), {
      plugins: realtimePlugins,
      trackId: track.id,
      inputCount: wantsNativeSidechain ? 2 : 1,
      sidechainInput: wantsNativeSidechain,
      sidechainTargetEffectId: sidechainTarget?.id || "",
      ...(provider === "native:vst3"
        ? { port: 8806, ...vst3RealtimeProfile() }
        : { port: 8805, blockFrames: 1024, minOutputBlocks: 4, maxOutputBlocks: 12, maxInFlight: 4, maxQueued: 6 }),
    });
  }

  async function stopTimelineRealtimeRoute() {
    await engine.clearRealtimeAUBridge();
    timelineRealtimeError = "";
  }

  function queueTimelineRealtimeParameter(effectId, paramId, value) {
    if (!timelineRealtimeOwnsEffect(effectId) || !engine.hasRealtimeAUBridgeForEffect(effectId)) return;
    const effect = getEffectTrack(effectId)?.effects?.find((item) => item.id === effectId);
    if (effect && !getPluginParameterCapability(effect, paramId).realtime) return;
    const params = timelineRealtimePendingParams.get(effectId) || {};
    params[paramId] = Number(value);
    timelineRealtimePendingParams.set(effectId, params);
    clearTimeout(timelineRealtimeParamTimer);
    timelineRealtimeParamTimer = window.setTimeout(async () => {
      const pending = Array.from(timelineRealtimePendingParams.entries());
      timelineRealtimePendingParams.clear();
      try {
        for (const [pendingEffectId, pendingParams] of pending) {
          const targetTrack = getEffectTrack(pendingEffectId);
          await engine.setRealtimeAUBridgeParams(pendingParams, pendingEffectId, targetTrack?.id || "");
        }
      } catch (err) {
        timelineRealtimeError = err.message;
        renderPluginEditor();
      }
    }, 36);
  }

  function queueNativeRealtimeParameter(effectId, paramId, value) {
    if (!nativeRealtimeOwnsEffect(effectId)) return;
    const effect = getEffectTrack(effectId)?.effects?.find((item) => item.id === effectId);
    if (effect && !getPluginParameterCapability(effect, paramId).realtime) return;
    const params = nativeRealtimePendingParams.get(effectId) || {};
    params[paramId] = Number(value);
    nativeRealtimePendingParams.set(effectId, params);
    clearTimeout(nativeRealtimeParamTimer);
    nativeRealtimeParamTimer = window.setTimeout(async () => {
      const pending = Array.from(nativeRealtimePendingParams.entries());
      nativeRealtimePendingParams.clear();
      try {
        for (const [pendingEffectId, pendingParams] of pending) {
          const data = await requestNativeRealtime("/parameters", {
            method: "POST",
            body: { effectId: pendingEffectId, params: pendingParams },
          });
          nativeRealtimeState = data.realtime || nativeRealtimeState;
        }
      } catch (err) {
        nativeRealtimeError = err.message;
        notifyError(`实时参数更新失败：${err.message}`);
        void refreshNativeRealtimeRouting({ rerender: false });
      }
    }, 36);
  }

  function renderPluginEditor() {
    if (pluginEditorRangePointerId !== null) {
      pluginEditorRefreshPending = true;
      return;
    }
    pluginEditorRefreshPending = false;
    const context = getPluginEditorContext();
    if (!context) {
      if (pluginEditor.open) pluginEditor.close();
      pluginEditorState = null;
      return;
    }
    const { track, effect: fx } = context;
    const def = getEffectDefinition(fx.pluginId);
    const params = def?.params || [];
    const native = fx.provider !== "builtin";
    const nativeGuiAvailable = ["native:au", "native:vst3"].includes(fx.provider) && fx.guiAvailable !== false;
    const nativeGuiActive = nativeGuiEffectId === fx.id;
    const nativeGuiRuntimeForFx = nativeGuiRuntime.effectId === fx.id ? nativeGuiRuntime : null;
    const renderVerification = fx.lastRenderVerification || null;
    const realtimeParamActive = timelineRealtimeOwnsEffect(fx.id);
    const chain = engine.trackNodes.get(track.id) || engine.returnNodes?.get(track.id);
    const baked = (engine.playing && Boolean(chain?.effectsRendered || chain?.preRendered))
      || (track.effects || []).some((effect) => {
        const item = normalizeEffectInstance(effect);
        return !item.bypass && item.provider !== "builtin" && !timelineRealtimeOwnsEffect(item.id);
      });
    const requiresReplay = native ? !realtimeParamActive : baked;
    const isAppleHipass = fx.provider === "native:au"
      && fx.componentManufacturer === "appl"
      && fx.componentSubType === "hpas";
    const incompatible = isKnownUnsupportedNativePlugin(fx);
    const sidechainCapability = native ? getPluginSidechainCapability(fx) : null;
    const status = incompatible
      ? "VST3 不兼容"
      : fx.audioReady === false
        ? "未验证音频"
        : requiresReplay
          ? "播放前处理"
          : "实时处理";
    pluginEditorTitle.textContent = fx.name || def?.name || fx.type || "插件";
    pluginEditorSubtitle.textContent = `${effectKindLabel(fx, def)} · ${track.name}`;
    pluginEditorBody.innerHTML = `
      <section class="plugin-editor-summary">
        <div class="plugin-editor-badges">
          <span class="plugin-badge">${escapeHtml(fx.format || (native ? "本机" : "内置效果"))}</span>
          <span class="plugin-badge ${incompatible || fx.audioReady === false ? "warning" : "ready"}">${status}</span>
          ${nativeGuiRuntimeForFx?.state === "connected" ? `<span class="plugin-badge ready">原生界面已同步</span>` : ""}
          ${nativeGuiRuntimeForFx?.state === "connecting" ? `<span class="plugin-badge warning">正在连接原生界面</span>` : ""}
          ${nativeGuiRuntimeForFx?.state === "disconnected" ? `<span class="plugin-badge warning">原生界面已断开</span>` : ""}
          ${nativeGuiRuntimeForFx?.state === "closed" ? `<span class="plugin-badge warning">原生界面已关闭</span>` : ""}
          ${nativeGuiRuntimeForFx?.state === "conflict" ? `<span class="plugin-badge warning">原生界面绑定冲突</span>` : ""}
          ${renderVerification?.verified && renderVerification.changed ? `<span class="plugin-badge ready">输出已验证变化</span>` : ""}
          ${renderVerification?.verified && !renderVerification.changed ? `<span class="plugin-badge warning">输出与输入基本一致</span>` : ""}
          <span class="plugin-badge">${params.length ? `${params.length} 个参数` : "参数未探测"}</span>
        </div>
        <p>${escapeHtml(effectNote(fx, def))}</p>
        ${renderVerification?.reason ? `<small class="plugin-render-verification">${escapeHtml(renderVerification.reason)}</small>` : ""}
        ${nativeGuiRuntimeForFx?.error ? `<small class="plugin-realtime-error">${escapeHtml(nativeGuiRuntimeForFx.error)}</small>` : ""}
      </section>
      <section class="plugin-editor-section">
        <div class="plugin-editor-section-head">
          <div>
            <span class="plugin-editor-kicker">控制</span>
            <h3>参数</h3>
          </div>
          <span class="muted">${params.length ? (requiresReplay ? "重新播放后生效" : "实时调整") : "暂无可编辑参数"}</span>
        </div>
        <div class="plugin-editor-params">
          ${params.length ? params.map((param) => pluginParamEditorHtml(track, fx, param)).join("") : pluginEditorEmptyHtml(fx, def)}
        </div>
      </section>
      <section class="plugin-editor-section plugin-editor-routing">
        <div class="plugin-editor-section-head">
          <div>
            <span class="plugin-editor-kicker">所在位置</span>
            <h3>${escapeHtml(track.name)}</h3>
          </div>
          <span class="muted">效果器链第 ${(track.effects || []).findIndex((item) => item.id === fx.id) + 1} 个</span>
        </div>
        <p>插件会按当前效果器链顺序处理该混音通道的音频。</p>
        ${native ? `<div class="plugin-sidechain-status ${sidechainCapability.statusClass}">
          <strong>原生 Sidechain</strong>
          <span>${escapeHtml(sidechainCapability.label)}</span>
          <small>${escapeHtml(sidechainCapability.reason)}</small>
        </div>` : ""}
      </section>
      ${nativeRealtimeRoutingHtml(fx)}
      ${timelineRealtimeRoutingHtml(fx)}
      <footer class="plugin-editor-footer">
        ${isAppleHipass ? `<button type="button" data-editor-safe-reset="${fx.id}" title="将 Cutoff 恢复到 80Hz，Resonance 恢复到 0dB">恢复安全值</button>` : ""}
        ${native ? `<button type="button" data-editor-runtime-refresh="${fx.id}">刷新运行状态</button>` : ""}
        ${nativeGuiAvailable ? `<button type="button" data-editor-native-gui="${fx.id}">${nativeGuiActive ? "重新打开原生界面" : nativeGuiRuntimeForFx?.state === "disconnected" ? "重连原生界面" : "打开原生界面"}</button><button type="button" data-editor-native-gui-close="${fx.id}" ${nativeGuiActive ? "" : "disabled"}>关闭原生界面</button>` : ""}
        <button type="button" data-editor-bypass="${fx.id}">${fx.bypass ? "启用插件" : "旁路插件"}</button>
        ${native ? `<button type="button" data-editor-hide="${fx.id}">隐藏插件</button>` : ""}
        <button type="button" class="danger-button" data-editor-remove="${fx.id}">删除插件</button>
      </footer>
    `;
  }

  function pluginParamEditorHtml(track, fx, param) {
    const value = fx.params?.[param.id] ?? param.value;
    const points = track.automation?.plugins?.[fx.id]?.[param.id] || [];
    const capability = getPluginParameterCapability(fx, param);
    const label = !capability.writable ? "只读" : !capability.automatable ? "手动" : "";
    return `
      <div class="plugin-param-editor">
        <div class="plugin-param-editor-head">
          <strong>${escapeHtml(param.label)}${label ? ` <small class="muted" title="${escapeHtml(capability.reason)}">${label}</small>` : ""}</strong>
          <output ${capability.writable ? 'tabindex="0" role="button" title="双击编辑数值"' : 'title="只读参数"'} data-editor-output="${fx.id}:${param.id}">${escapeHtml(formatParamValue(param, value))}</output>
        </div>
        <input type="range" min="${param.min}" max="${param.max}" step="${param.step}" value="${value}" aria-label="${escapeHtml(param.label)}" ${capability.writable ? "" : 'disabled title="只读参数"'} data-editor-param="${fx.id}" data-editor-param-id="${param.id}" />
        <div class="plugin-param-editor-foot">
          <span class="muted">${escapeHtml(`${param.min}${param.unit || ""} - ${param.max}${param.unit || ""}`)}</span>
          <span class="plugin-param-editor-actions">
            <button type="button" data-editor-auto="${fx.id}" data-editor-auto-param="${param.id}" ${capability.automatable ? "" : `disabled title="${escapeHtml(capability.reason)}"`}>写入自动化</button>
            <button type="button" data-editor-clear="${fx.id}" data-editor-clear-param="${param.id}" ${points.length ? "" : "disabled"}>清空 ${points.length ? points.length : ""}</button>
          </span>
        </div>
      </div>
    `;
  }

  function isPluginValueEditing() {
    return Boolean(pluginEditor.querySelector("[data-editor-value-editor]"));
  }

  function beginPluginValueEdit(output) {
    const [effectId, paramId] = String(output.getAttribute("data-editor-output") || "").split(":");
    if (!effectId || !paramId) return;
    const context = getPluginEditorContext();
    if (!context || context.effect.id !== effectId || isPluginValueEditing()) return;
    const def = getEffectDefinition(context.effect.pluginId);
    const param = def?.params.find((item) => item.id === paramId);
    if (!param || !getPluginParameterCapability(context.effect, param).writable) return;
    const current = Number(context.effect.params?.[paramId] ?? param.value);
    const input = document.createElement("input");
    input.type = "number";
    input.min = String(param.min);
    input.max = String(param.max);
    input.step = String(param.step);
    input.value = Number.isFinite(current) ? String(current) : String(param.value);
    input.className = "plugin-param-value-input";
    input.dataset.editorValueEditor = "true";
    input.dataset.editorValueEffect = effectId;
    input.dataset.editorValueParam = paramId;
    input.dataset.editorValueInitial = input.value;
    output.replaceWith(input);
    input.focus();
    input.select();
  }

  function finishPluginValueEdit(input, { cancel = false } = {}) {
    const effectId = input.getAttribute("data-editor-value-effect");
    const paramId = input.getAttribute("data-editor-value-param");
    const context = getPluginEditorContext();
    if (!effectId || !paramId || !context || context.effect.id !== effectId) return;
    if (cancel) {
      renderPluginEditor();
      return;
    }
    const def = getEffectDefinition(context.effect.pluginId);
    const param = def?.params.find((item) => item.id === paramId);
    if (param && !getPluginParameterCapability(context.effect, param).writable) {
      renderPluginEditor();
      return;
    }
    const numeric = Number(input.value);
    if (!param || !Number.isFinite(numeric)) {
      input.value = input.dataset.editorValueInitial || "";
      input.focus();
      input.select();
      notifyError("请输入有效的参数数值");
      return;
    }
    const value = Math.max(param.min, Math.min(param.max, numeric));
    setPluginParam(store, {
      trackId: context.track.id,
      effectId,
      paramId,
      value,
    });
    queueNativeRealtimeParameter(effectId, paramId, value);
    queueTimelineRealtimeParameter(effectId, paramId, value);
    queueNativeGuiParameter(effectId, paramId, value);
    renderPluginEditor();
  }

  function pluginEditorEmptyHtml(fx, def) {
    if (fx.provider === "native:clap" && !(def?.params || []).length) {
      return `<div class="plugin-editor-empty"><strong>需要先探测参数</strong><p>宿主已经连接该 CLAP 插件。完成参数探测后，这里会显示可调节控件。</p><button type="button" data-editor-probe="${fx.id}">探测参数</button></div>`;
    }
    if (isKnownUnsupportedNativePlugin(fx)) {
      return `<div class="plugin-editor-empty"><strong>当前 VST3 宿主无法处理 Ozone 11</strong><p>插件本身已被识别，但当前 VST3 版本无法进入音频处理状态。请删除此实例，并从本机插件中选择 <strong>iZotope: Ozone 11（AU）</strong>。</p></div>`;
    }
    if (fx.provider !== "builtin") {
      return `<div class="plugin-editor-empty"><strong>音频处理已就绪，参数读取尚未完成</strong><p>当前插件会在播放前处理音频，也可以参与离线渲染；厂商原生窗口可单独打开。</p></div>`;
    }
    return `<div class="plugin-editor-empty"><strong>暂无可编辑参数</strong><p>这个效果器当前只提供固定处理。</p></div>`;
  }

  function pxPerBeat() {
    return store.project.pxPerBeat || 56;
  }

  function trackHeight() {
    return store.project.trackHeight || 108;
  }

  function beatToPx(beat) {
    return beat * pxPerBeat();
  }

  function pxToBeat(px) {
    return px / pxPerBeat();
  }

  function effectiveTimelineBeats(project = store.project) {
    const barBeats = Math.max(1, Number(project.timeSignature?.[0]) || 4);
    let maxBeat = Math.max(16, Number(project.timelineBeats) || 64);
    for (const chord of project.chordTrack?.events || []) maxBeat = Math.max(maxBeat, chord.startBeat + chord.durationBeats);
    for (const section of project.songSections?.events || []) maxBeat = Math.max(maxBeat, section.startBeat + section.durationBeats);
    for (const track of project.tracks || []) {
      for (const clip of track.clips || []) {
        const endBeat = (Number(clip.startBeat) || 0) + engine.secToBeats(Math.max(0, Number(clip.durationSec) || 0));
        if (Number.isFinite(endBeat)) maxBeat = Math.max(maxBeat, endBeat);
      }
      for (const note of track.midiNotes || []) {
        const endBeat = (Number(note.startBeat) || 0) + Math.max(0, Number(note.durationBeats) || 0);
        if (Number.isFinite(endBeat)) maxBeat = Math.max(maxBeat, endBeat);
      }
    }
    // 在最后一个片段后留一小节空白，并向完整小节取整。
    return Math.ceil((maxBeat + barBeats) / barBeats) * barBeats;
  }

  function timelineBeatAtClientX(clientX) {
    const rect = tracksEl.getBoundingClientRect();
    return Math.max(0, pxToBeat(clientX - rect.left + scrollEl.scrollLeft));
  }

  function restoreHorizontalZoomAnchor(anchorBeat, anchorOffset) {
    requestAnimationFrame(() => {
      scrollEl.scrollLeft = Math.max(0, beatToPx(anchorBeat) - anchorOffset);
    });
  }

  function zoomHorizontal(direction, clientX = scrollEl.getBoundingClientRect().left + scrollEl.clientWidth / 2, { history = true } = {}) {
    const rect = scrollEl.getBoundingClientRect();
    const anchorOffset = clientX - rect.left;
    const anchorBeat = timelineBeatAtClientX(clientX);
    zoomTimeline(store, direction, { history });
    restoreHorizontalZoomAnchor(anchorBeat, anchorOffset);
  }

  function zoomHorizontalByFactor(factor, clientX = scrollEl.getBoundingClientRect().left + scrollEl.clientWidth / 2, { history = true } = {}) {
    const rect = scrollEl.getBoundingClientRect();
    const anchorOffset = clientX - rect.left;
    const anchorBeat = timelineBeatAtClientX(clientX);
    const current = pxPerBeat();
    const next = Math.max(2.5, Math.min(180, current * factor));
    if (Math.abs(next - current) < 0.01) return;
    store.project.pxPerBeat = next;
    store.emit({ history });
    restoreHorizontalZoomAnchor(anchorBeat, anchorOffset);
  }

  function zoomVerticalByFactor(factor, { history = true } = {}) {
    const current = trackHeight();
    const next = Math.max(76, Math.min(220, current * factor));
    if (Math.abs(next - current) < 0.01) return;
    store.project.trackHeight = next;
    store.emit({ history });
  }

  function zoomVertical(direction, { history = true } = {}) {
    zoomTrackHeight(store, direction, { history });
  }

  function resetTimelineZoom() {
    const rect = scrollEl.getBoundingClientRect();
    const anchorOffset = rect.width / 2;
    const anchorBeat = timelineBeatAtClientX(rect.left + anchorOffset);
    store.project.pxPerBeat = 20;
    store.project.trackHeight = 108;
    store.emit();
    restoreHorizontalZoomAnchor(anchorBeat, anchorOffset);
  }

  function fitTimelineToView({ history = false } = {}) {
    const beats = effectiveTimelineBeats(store.project);
    const availableWidth = Math.max(240, scrollEl.clientWidth - 16);
    const next = Math.max(2.5, Math.min(180, availableWidth / Math.max(1, beats)));
    store.project.pxPerBeat = Math.round(next * 100) / 100;
    store.emit({ history });
    requestAnimationFrame(() => {
      scrollEl.scrollLeft = 0;
    });
  }

  function snapBeatForPointer(beat, event) {
    return snapBeat(store, beat, { bypass: Boolean(event?.altKey || event?.ctrlKey) });
  }

  function formatBars(beat) {
    const [n] = store.project.timeSignature || [4, 4];
    const bar = Math.floor(beat / n) + 1;
    const beatInBar = Math.floor(beat % n) + 1;
    const tick = Math.floor((beat % 1) * 4) + 1;
    return `${bar}.${beatInBar}.${tick}`;
  }

  function renderRuler() {
    const beats = effectiveTimelineBeats(store.project);
    const [n] = store.project.timeSignature || [4, 4];
    rulerEl.style.width = `${beatToPx(beats)}px`;
    rulerEl.style.setProperty("--px-per-beat", `${pxPerBeat()}px`);
    rulerEl.innerHTML = "";
    const baseDivision = Number(store.project.gridDivision) || 0.25;
    // 视图缩得很远时，不为 1/16 等细网格创建成千上万个 DOM 标记。
    // 保持至少约 7px 的视觉间距，小节线/小节号仍然保留。
    let division = baseDivision;
    while (beatToPx(division) < 7 && division < n) division *= 2;
    division = Math.min(division, n);
    const barPx = Math.max(1, beatToPx(n));
    const labelEveryBars = Math.max(1, Math.ceil(34 / barPx));
    for (let b = 0; b <= beats + 0.0001; b += division) {
      const mark = document.createElement("div");
      const barIndex = Math.round(b / n);
      const isBar = Math.abs((b / n) - barIndex) < 0.001;
      mark.className = `mark${isBar ? "" : " minor"}`;
      mark.style.left = `${beatToPx(b)}px`;
      if (isBar && barIndex % labelEveryBars === 0) mark.textContent = String(barIndex + 1);
      rulerEl.appendChild(mark);
    }
  }

  function renderTimeSelection() {
    const selection = store.project.timeSelection;
    const active = Boolean(selection?.enabled && Number(selection.endBeat) > Number(selection.startBeat));
    const trackIndex = selection?.scope === "track"
      ? store.project.tracks.findIndex((track) => track.id === selection.trackId)
      : -1;
    const track = trackIndex >= 0 ? store.project.tracks[trackIndex] : null;
    timeSelectionTools?.setAttribute("data-active", String(active));
    if (timeSelectionLabel) {
      timeSelectionLabel.textContent = active
        ? `${track ? `${track.name} · ` : "全部音轨 · "}${formatBars(selection.startBeat)}–${formatBars(selection.endBeat)}`
        : "未选时间";
    }
    tracksEl.querySelector(".time-selection")?.remove();
    if (!active) return;
    const range = document.createElement("div");
    range.className = `time-selection${track ? " track-scope" : " global-scope"}`;
    range.style.left = `${beatToPx(selection.startBeat)}px`;
    range.style.width = `${Math.max(2, beatToPx(selection.endBeat - selection.startBeat))}px`;
    range.style.top = `${track ? trackIndex * trackHeight() : 0}px`;
    range.style.height = `${track ? trackHeight() : Math.max(trackHeight(), store.project.tracks.length * trackHeight())}px`;
    if (track) range.dataset.trackId = track.id;
    tracksEl.appendChild(range);
  }

  async function paintClipWave(canvas, clip, color) {
    const file = store.getFile(clip.fileId);
    if (!file || isMidiFile(file)) return;
    const peaks = await getPeaks(engine, clip.fileId, 320);
    if (!peaks || !file.durationSec) return;
    drawWaveform(canvas, peaks, {
      color: "rgba(255,255,255,0.88)",
      offsetRatio: clip.offsetSec / file.durationSec,
      durationRatio: clipSourceDurationSec(clip) / file.durationSec,
      bg: "transparent",
    });
  }


  function renderMidiRegionsInLane(track, lane) {
    for (const region of normalizeMidiRegions(track)) {
      const { notes } = getMidiRegionContent(track, region.id);
      const pitchValues = notes.map((note) => note.pitch);
      const lowPitch = pitchValues.length ? Math.min(...pitchValues) : 36;
      const highPitch = pitchValues.length ? Math.max(...pitchValues) : 84;
      const pitchSpan = Math.max(12, highPitch - lowPitch);
      const el = document.createElement("div");
      el.className = `midi-region${track.selectedMidiRegionId === region.id ? " selected" : ""}`;
      el.dataset.midiRegionId = region.id;
      el.tabIndex = 0;
      el.setAttribute("role", "button");
      el.setAttribute("aria-label", `${region.name}，起点 ${region.startBeat} 拍，长度 ${region.durationBeats} 拍`);
      el.style.left = `${beatToPx(region.startBeat)}px`;
      el.style.width = `${Math.max(18, beatToPx(region.durationBeats))}px`;
      el.style.height = `${Math.max(30, trackHeight() - 22)}px`;
      el.style.setProperty("--midi-region-color", colorForId(track.id));
      el.innerHTML = `
        <div class="midi-region-label">${escapeHtml(region.name)}</div>
        <div class="midi-region-notes" aria-hidden="true">
          ${notes.map((note) => {
            const left = (note.startBeat - region.startBeat) / region.durationBeats * 100;
            const width = note.durationBeats / region.durationBeats * 100;
            const top = (highPitch - note.pitch) / pitchSpan * 72 + 18;
            return `<i style="left:${left}%;width:${Math.max(0.25, width)}%;top:${top}%;background:${getMidiPitchVelocityColor(note.pitch, note.velocity)}"></i>`;
          }).join("")}
        </div>
        <span class="midi-region-resize" data-midi-region-resize title="调整 Region 长度"></span>
      `;
      el.addEventListener("pointerdown", (event) => onMidiRegionDown(event, track, region));
      el.addEventListener("dblclick", (event) => {
        event.preventDefault();
        setWorkspacePanel("inspector", true);
        selectMidiRegion(store, { trackId: track.id, regionId: region.id });
        pianoRollPanel.querySelector(".piano-roll-grid")?.focus();
      });
      el.addEventListener("keydown", (event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        selectMidiRegion(store, { trackId: track.id, regionId: region.id });
        pianoRollPanel.querySelector(".piano-roll-grid")?.focus();
      });
      lane.appendChild(el);
    }
  }


  function renderMidiTakePanel(track) {
    if (!track || track.kind !== "midi" || !(track.takes || []).length) {
      midiTakePanel.hidden = true;
      midiTakePanel.innerHTML = "";
      return;
    }
    const filter = midiTakePanel.dataset.filter || "all";
    const takes = (track.takes || []).filter((take) => {
      if (filter === "visible") return !take.hidden;
      if (filter === "hidden") return take.hidden;
      if (filter === "muted") return take.muted;
      return true;
    });
    midiTakePanel.hidden = false;
    midiTakePanel.innerHTML = `
      <header class="midi-take-panel-head">
        <div><strong>Take 管理</strong><span>${track.takes.length} 个 Take · ${takes.length} 个当前视图</span></div>
        <select data-midi-panel-filter aria-label="Take 筛选">
          <option value="all" ${filter === "all" ? "selected" : ""}>全部</option>
          <option value="visible" ${filter === "visible" ? "selected" : ""}>可播放</option>
          <option value="hidden" ${filter === "hidden" ? "selected" : ""}>已隐藏</option>
          <option value="muted" ${filter === "muted" ? "selected" : ""}>已静音</option>
        </select>
      </header>
      <div class="midi-take-panel-actions">
        <button type="button" data-midi-panel-select-all>选择当前</button>
        <button type="button" data-midi-panel-clear-selection>取消选择</button>
        <button type="button" data-midi-panel-hide>隐藏所选</button>
        <button type="button" data-midi-panel-restore>恢复所选</button>
      </div>
      <div class="midi-take-panel-list">
        ${takes.map((take) => `
          <label class="midi-take-panel-row${take.hidden ? " hidden" : ""}">
            <input type="checkbox" data-midi-panel-check value="${escapeHtml(take.id)}" />
            <span class="midi-take-panel-name">${escapeHtml(take.name)}</span>
            <span class="midi-take-panel-meta">${take.hidden ? "已隐藏" : take.muted ? "已静音" : "可播放"} · ${take.startBeat.toFixed(2)}-${take.endBeat.toFixed(2)}拍</span>
            <button type="button" data-midi-panel-select="${escapeHtml(take.id)}">查看</button>
          </label>
        `).join("")}
      </div>
    `;
  }


  function syncRangeVisual(input, output, formatter = (value) => String(value)) {
    if (!input) return;
    const min = Number(input.min || 0);
    const max = Number(input.max || 1);
    const value = Number(input.value || 0);
    const span = Math.max(0.000001, max - min);
    const pct = Math.max(0, Math.min(100, ((value - min) / span) * 100));
    input.style.setProperty("--range-pct", `${pct}%`);
    if (output) output.textContent = formatter(value);
  }

  function syncInspectorControlVisuals() {
    syncRangeVisual(inspGain, inspGainReadout, (value) => `${Math.round(value * 100)}%`);
    syncRangeVisual(inspSendReverb, inspSendReverbReadout, (value) => `${Math.round(value * 100)}%`);
    syncRangeVisual(inspFadeIn, inspFadeInReadout, (value) => `${value.toFixed(2)}s`);
    syncRangeVisual(inspFadeOut, inspFadeOutReadout, (value) => `${value.toFixed(2)}s`);
  }

  async function renderInspector() {
    const sel = store.project.selectedClipId
      ? store.findClip(store.project.selectedClipId)
      : null;
    const selectedTrack = store.project.tracks.find((t) => t.id === store.project.selectedTrackId);
    dawPanel.classList.toggle("inspector-idle", !sel && !selectedTrack);
    const midiInspectorOpen = !sel && selectedTrack?.kind === "midi";
    const inspectorModeChanged = dawPanel.classList.contains("midi-inspector-open") !== Boolean(midiInspectorOpen);
    dawPanel.classList.toggle("midi-inspector-open", midiInspectorOpen);
    if (inspectorModeChanged && inspector) {
      inspector.style.removeProperty("height");
      const key = midiInspectorOpen ? "chatdaw.midiInspectorHeight" : "chatdaw.inspectorHeight";
      const savedHeight = Number(localStorage.getItem(key));
      if (Number.isFinite(savedHeight) && savedHeight > 0) setInspectorHeight(savedHeight, { persist: false });
    }
    renderMidiTakePanel(selectedTrack);
    if (!sel) {
      inspName.textContent = selectedTrack ? selectedTrack.name : "选择一个片段";
      inspStats.textContent = selectedTrack ? "当前选中音轨" : "";
      inspFadeIn.disabled = true;
      inspFadeOut.disabled = true;
      inspFadeReadout.textContent = "未选中片段";
      inspStretchDuration.disabled = true;
      stretchApplyButton.disabled = true;
      detectTransientsButton.disabled = true;
      alignTransientsButton.disabled = true;
      inspStretchReadout.textContent = "选择片段后可调整";
      inspTransientStatus.textContent = "未检测";
      if (selectedTrack) {
        inspPan.value = String(selectedTrack.pan);
        updateTrackPanKnobVisual(inspPanKnob, selectedTrack.pan);
        requestAnimationFrame(syncInspectorControlVisuals);
        inspGain.value = String(selectedTrack.volume);
        inspSendReverb.value = String(selectedTrack.sends?.["return-reverb"] || 0);
        renderEffectRack(selectedTrack);
        renderAutomationPanel(selectedTrack);
        renderPianoRoll(selectedTrack);
      } else {
        automationPanel.innerHTML = "";
        effectRack.innerHTML = `<div class="empty-rack">选中片段或音轨后可编辑插件链。</div>`;
        pianoRollPanel.hidden = true;
      }
      const ctx = inspWave.getContext("2d");
      inspWave.width = inspWave.clientWidth;
      inspWave.height = inspWave.clientHeight;
      ctx.clearRect(0, 0, inspWave.width, inspWave.height);
      return;
    }
    const file = store.getFile(sel.clip.fileId);
    inspName.textContent = file?.name || sel.clip.id;
    inspStats.textContent = `${sel.clip.durationSec.toFixed(2)} 秒 · 第 ${sel.clip.startBeat.toFixed(2)} 拍 · ${sel.track.name}`;
    inspFadeIn.disabled = false;
    inspFadeOut.disabled = false;
    const maxFade = Math.max(0.01, Number((sel.clip.durationSec * 0.5).toFixed(2)));
    inspFadeIn.max = String(maxFade);
    inspFadeOut.max = String(maxFade);
    inspFadeIn.value = String(Math.min(sel.clip.fadeInSec || 0, maxFade));
    inspFadeOut.value = String(Math.min(sel.clip.fadeOutSec || 0, maxFade));
    inspFadeReadout.textContent = `淡入 ${(sel.clip.fadeInSec || 0).toFixed(2)} 秒 · 淡出 ${(sel.clip.fadeOutSec || 0).toFixed(2)} 秒`;
    const sourceDuration = clipSourceDurationSec(sel.clip);
    const stretchRate = clipPlaybackRate(sel.clip);
    inspStretchDuration.disabled = false;
    stretchApplyButton.disabled = false;
    detectTransientsButton.disabled = false;
    alignTransientsButton.disabled = (store.project.selectedClipIds || []).filter((id) => id !== sel.clip.id).length < 1;
    inspStretchDuration.value = String(Number(sel.clip.durationSec || sourceDuration).toFixed(3));
    inspStretchReadout.textContent = `源 ${sourceDuration.toFixed(2)} 秒 · ${stretchRate.toFixed(3)}× · 音高随速度变化`;
    const markerCount = (sel.clip.transientMarkers || []).filter((marker) => {
      const time = Number(marker?.timeSec) || 0;
      return time >= (Number(sel.clip.offsetSec) || 0) && time <= (Number(sel.clip.offsetSec) || 0) + sourceDuration;
    }).length;
    inspTransientStatus.textContent = markerCount ? `已检测 ${markerCount} 个瞬态` : "未检测";
    inspPan.value = String(sel.track.pan);
    updateTrackPanKnobVisual(inspPanKnob, sel.track.pan);
    requestAnimationFrame(syncInspectorControlVisuals);
    inspGain.value = String(sel.track.volume);
    inspSendReverb.value = String(sel.track.sends?.["return-reverb"] || 0);
      renderEffectRack(sel.track);
      renderAutomationPanel(sel.track);
    pianoRollPanel.hidden = true;
    const peaks = await getPeaks(engine, sel.clip.fileId, 800);
    drawWaveform(inspWave, peaks, {
      color: "rgba(125,255,179,0.9)",
      bg: "#0e0e10",
      offsetRatio: file?.durationSec
        ? sel.clip.offsetSec / file.durationSec
        : 0,
      durationRatio: file?.durationSec
        ? clipSourceDurationSec(sel.clip) / file.durationSec
        : 1,
    });
  }

  function renderEffectRack(track) {
    effectRack.innerHTML = "";
    const effects = (track.effects || []).map((fx) => normalizeEffectInstance(fx));
    if (!effects.length) {
      effectRack.innerHTML = `<div class="empty-rack">当前音轨还没有插件。</div>`;
      return;
    }

    for (const fx of effects) {
      const index = effects.findIndex((item) => item.id === fx.id);
      const def = getEffectDefinition(fx.pluginId);
      const params = def?.params || [];
      const item = document.createElement("div");
      item.className = "effect-item" + (fx.bypass ? " bypassed" : "");
      item.innerHTML = `
        <div class="effect-head">
          <button type="button" class="effect-open" data-open-effect="${fx.id}" title="打开插件编辑器">
            <strong>${escapeHtml(fx.name || def?.name || fx.type)}</strong>
            <span class="effect-open-mark">↗</span>
          </button>
          <span class="effect-kind">${escapeHtml(effectKindLabel(fx, def))}</span>
          <div class="effect-actions">
            <button type="button" data-move-fx="${fx.id}" data-dir="up" title="上移" aria-label="上移" ${index === 0 ? "disabled" : ""}>↑</button>
            <button type="button" data-move-fx="${fx.id}" data-dir="down" title="下移" aria-label="下移" ${index === effects.length - 1 ? "disabled" : ""}>↓</button>
            <button type="button" data-bypass="${fx.id}" title="${fx.bypass ? "启用插件" : "旁路插件"}" aria-label="${fx.bypass ? "启用插件" : "旁路插件"}">${fx.bypass ? "启" : "旁"}</button>
            <button type="button" data-remove="${fx.id}" title="删除插件" aria-label="删除插件">删</button>
          </div>
        </div>
        <button type="button" class="effect-summary" data-open-effect="${fx.id}">
          <span>${params.length ? `可调参数 ${params.length} 个` : escapeHtml(effectNote(fx, def))}</span>
          <span class="effect-summary-action">打开编辑器</span>
        </button>
      `;
      effectRack.appendChild(item);
    }
    const copy = document.createElement("div");
    copy.className = "effect-copy-row";
    copy.innerHTML = `
      <span>复制插件链到</span>
      <select data-copy-target>
        ${trackOptionsHtml(store, track.id)}
      </select>
      <button type="button" data-copy-chain="${track.id}">复制</button>
    `;
    effectRack.appendChild(copy);
  }

  function renderAutomationPanel(track) {
    const volumePoints = track.automation?.volume || [];
    const panPoints = track.automation?.pan || [];
    automationPanel.innerHTML = `
      <div class="automation-head">
        <strong>自动化</strong>
        <span>${volumePoints.length} 个音量点 · ${panPoints.length} 个声像点</span>
      </div>
      <div class="automation-actions">
        <button type="button" data-auto-add="volume">写入音量点</button>
        <button type="button" data-auto-add="pan">写入声像点</button>
        <button type="button" data-auto-clear="volume">清音量</button>
        <button type="button" data-auto-clear="pan">清声像</button>
      </div>
      <div class="automation-points">
        ${automationPointsHtml("音量", volumePoints)}
        ${automationPointsHtml("声像", panPoints)}
      </div>
    `;
  }

  function automationOptionsForTrack(track) {
    const options = [
      { key: "volume", label: "音量", min: 0, max: 1, fallback: Number(track.volume) || 0, points: track.automation?.volume || [] },
      { key: "pan", label: "声像", min: -1, max: 1, fallback: Number(track.pan) || 0, points: track.automation?.pan || [] },
    ];
    for (const effect of track.effects || []) {
      const normalized = normalizeEffectInstance(effect);
      const definition = getEffectDefinition(normalized.pluginId);
      for (const param of definition?.params || []) {
        if (!getPluginParameterCapability(normalized, param).automatable) continue;
        options.push({
          key: "plugin:" + effect.id + ":" + param.id,
          label: (normalized.name || definition.name || "插件") + " · " + param.label,
          min: Number(param.min),
          max: Number(param.max),
          fallback: Number(normalized.params?.[param.id] ?? param.value),
          points: track.automation?.plugins?.[effect.id]?.[param.id] || [],
          param,
        });
      }
    }
    return options.filter((item) => Number.isFinite(item.min) && Number.isFinite(item.max) && item.max > item.min);
  }

  function selectedAutomationTrack() {
    return store.project.tracks.find((track) => track.id === store.project.selectedTrackId) || null;
  }

  function currentAutomationOption(track) {
    if (!track) return null;
    const options = automationOptionsForTrack(track);
    if (!options.length) return null;
    const currentKey = options.some((item) => item.key === track.automationView)
      ? track.automationView
      : options[0].key;
    track.automationView = currentKey;
    return options.find((item) => item.key === currentKey) || options[0];
  }

  function renderAutomationToolbar() {
    if (!automationToolbar || !automationModeButton || !automationParamSelect) return;

    const track = selectedAutomationTrack();
    const options = track ? automationOptionsForTrack(track) : [];
    const option = track ? currentAutomationOption(track) : null;

    automationToolbar.dataset.active = automationMode ? "true" : "false";
    automationModeButton.setAttribute("aria-pressed", automationMode ? "true" : "false");
    automationModeButton.classList.toggle("active", automationMode);
    automationModeButton.title = automationMode ? "关闭轨道自动化" : "打开轨道自动化";

    const showControls = automationMode;
    automationParamSelect.hidden = !showControls;
    automationClearButton.hidden = !showControls;
    automationParamCount.hidden = !showControls;

    automationParamSelect.disabled = !track || !options.length;
    automationClearButton.disabled = !track || !option || !option.points.length;

    if (!track || !options.length) {
      automationParamSelect.innerHTML = '<option value="">请先选择轨道</option>';
      if (automationParamCount) automationParamCount.textContent = "0 点";
      return;
    }

    automationParamSelect.innerHTML = options.map((item) => {
      const prefix = item.key.startsWith("plugin:") ? "效果器 · " : "轨道 · ";
      return '<option value="' + escapeHtml(item.key) + '"' +
        (item.key === option.key ? " selected" : "") + '>' +
        escapeHtml(prefix + item.label) + '</option>';
    }).join("");

    if (automationParamCount) {
      automationParamCount.textContent = `${option.points.length} 点`;
    }
  }

  function automationLaneValue(option, clientY, rect) {
    const topInset = 8;
    const bottomInset = 8;
    const usableHeight = Math.max(1, rect.height - topInset - bottomInset);
    const ratio = Math.max(0, Math.min(1, (clientY - rect.top - topInset) / usableHeight));
    return option.max - ratio * (option.max - option.min);
  }

  function automationLaneBeat(clientX, rect) {
    return pxToBeat(Math.max(0, clientX - rect.left));
  }

  function updateAutomationLaneVisual(state) {
    const { option, svg, label } = state;
    const timelineBeats = effectiveTimelineBeats(store.project);
    const width = Math.max(1, Math.round(beatToPx(timelineBeats)));
    const height = Math.max(48, trackHeight());
    const topInset = 8;
    const bottomInset = 8;
    const usableHeight = Math.max(1, height - topInset - bottomInset);
    const points = Array.isArray(option.points)
      ? option.points.slice().sort((a, b) => a.beat - b.beat)
      : [];
    const lastValue = points.length ? Number(points[points.length - 1].value) : option.fallback;
    const curve = [
      { beat: 0, value: option.fallback },
      ...points,
      { beat: timelineBeats, value: Number.isFinite(lastValue) ? lastValue : option.fallback },
    ];

    const toPoint = (point) => {
      const x = Math.max(0, Math.min(width, beatToPx(Number(point.beat) || 0)));
      const ratio = (Number(point.value) - option.min) / (option.max - option.min);
      const normalized = Math.max(0, Math.min(1, ratio));
      const y = topInset + (1 - normalized) * usableHeight;
      return x.toFixed(2) + "," + y.toFixed(2);
    };

    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.style.width = `${width}px`;
    svg.style.height = `${height}px`;

    const circles = points.map((point) => {
      const xy = toPoint(point).split(",");
      const selected = automationSelectedPoint?.pointId === point.id ? " selected" : "";
      return '<circle class="automation-point' + selected + '" cx="' + xy[0] + '" cy="' + xy[1] + '" r="4" tabindex="0" data-automation-point="' + escapeHtml(point.id) + '" />';
    }).join("");

    svg.innerHTML =
      '<polyline class="automation-curve" points="' + curve.map(toPoint).join(" ") + '"></polyline>' +
      circles;

    if (label) {
      label.innerHTML = `<strong>${escapeHtml(option.label)}</strong><span>${option.points.length} 点</span>`;
    }
  }

  function renderAutomationLane(track, project) {
    if (!automationMode || project.selectedTrackId !== track.id) return null;

    const options = automationOptionsForTrack(track);
    if (!options.length) return null;
    const option = currentAutomationOption(track);
    if (!option) return null;

    const lane = document.createElement("div");
    lane.className = "automation-lane automation-overlay";
    lane.style.width = beatToPx(effectiveTimelineBeats(project)) + "px";
    lane.style.height = trackHeight() + "px";
    lane.dataset.trackId = track.id;
    lane.dataset.automationParam = option.key;

    const label = document.createElement("div");
    label.className = "automation-overlay-label";
    lane.appendChild(label);

    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.classList.add("automation-lane-svg");
    svg.tabIndex = 0;
    svg.setAttribute("role", "application");
    svg.setAttribute("aria-label", option.label + "自动化");
    lane.appendChild(svg);

    const state = { track, option, svg, lane, label };
    updateAutomationLaneVisual(state);

    svg.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const pointElement = event.target.closest?.("[data-automation-point]");
      const rect = svg.getBoundingClientRect();

      if (!pointElement) {
        const point = addAutomationPoint(store, {
          trackId: track.id,
          param: option.key,
          beat: automationLaneBeat(event.clientX, rect),
          value: automationLaneValue(option, event.clientY, rect),
        });
        automationSelectedPoint = {
          trackId: track.id,
          param: option.key,
          pointId: point.id,
        };
        return;
      }

      automationSelectedPoint = {
        trackId: track.id,
        param: option.key,
        pointId: pointElement.dataset.automationPoint,
      };
      const point = option.points.find((item) => item.id === automationSelectedPoint.pointId);
      if (!point) return;

      svg.focus();
      automationDragState = {
        trackId: track.id,
        param: option.key,
        point,
        option,
        svg,
        moved: false,
      };

      const move = (moveEvent) => {
        if (!automationDragState) return;
        const moveRect = svg.getBoundingClientRect();
        automationDragState.point.beat = snapBeat(
          store,
          automationLaneBeat(moveEvent.clientX, moveRect),
          { bypass: moveEvent.altKey },
        );
        automationDragState.point.value = Math.max(
          option.min,
          Math.min(option.max, automationLaneValue(option, moveEvent.clientY, moveRect)),
        );
        automationDragState.moved = true;
        updateAutomationLaneVisual(state);
      };

      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        if (automationDragState?.moved) {
          moveAutomationPoint(store, {
            trackId: track.id,
            param: option.key,
            pointId: point.id,
            beat: point.beat,
            value: point.value,
          });
        }
        automationDragState = null;
      };

      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up, { once: true });
    });

    svg.addEventListener("contextmenu", (event) => {
      const pointElement = event.target.closest?.("[data-automation-point]");
      if (!pointElement) return;
      event.preventDefault();
      event.stopPropagation();
      deleteAutomationPoint(store, {
        trackId: track.id,
        param: option.key,
        pointId: pointElement.dataset.automationPoint,
      });
      automationSelectedPoint = null;
    });

    svg.addEventListener("keydown", (event) => {
      if (
        (event.key !== "Delete" && event.key !== "Backspace") ||
        automationSelectedPoint?.trackId !== track.id ||
        automationSelectedPoint?.param !== option.key
      ) return;
      event.preventDefault();
      deleteAutomationPoint(store, {
        trackId: track.id,
        param: option.key,
        pointId: automationSelectedPoint.pointId,
      });
      automationSelectedPoint = null;
    });

    return lane;
  }

  async function renderBank(token) {
    bankGrid.innerHTML = "";
    for (const f of store.project.files) {
      if (token !== renderToken) return;
      const pad = document.createElement("div");
      pad.className = "bank-pad";
      pad.draggable = true;
      pad.dataset.fileId = f.id;
      const canvas = document.createElement("canvas");
      const label = document.createElement("div");
      label.className = "label";
      label.textContent = f.name;
      pad.appendChild(canvas);
      pad.appendChild(label);
      pad.addEventListener("dragstart", (e) => {
        e.dataTransfer.setData("text/file-id", f.id);
      });
      pad.addEventListener("dblclick", () => {
        addClipToNewTrack(store, engine, {
          fileId: f.id,
          startBeat: engine.getPlayheadBeat(),
        });
      });
      bankGrid.appendChild(pad);
      if (isMidiFile(f)) {
        pad.classList.add("midi-resource");
        pad.draggable = false;
        label.textContent = `MIDI · ${f.name}`;
        continue;
      }
      const peaks = await getPeaks(engine, f.id, 160);
      drawWaveform(canvas, peaks, {
        color: "rgba(255,255,255,0.8)",
        bg: colorForId(f.id),
      });
    }
  }

  function clampTrackPanValue(value) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return 0;
    return Math.max(-1, Math.min(1, numeric));
  }

  function trackPanLabel(value) {
    const pan = clampTrackPanValue(value);
    if (Math.abs(pan) < 0.005) return "C";
    return `${pan < 0 ? "L" : "R"}${Math.round(Math.abs(pan) * 100)}`;
  }

  function updateTrackPanKnobVisual(knob, value) {
    if (!knob) return;
    const pan = clampTrackPanValue(value);
    const angle = pan * 132;
    knob.dataset.panValue = String(pan);
    knob.style.setProperty("--pan-angle", `${angle}deg`);
    knob.setAttribute("aria-valuenow", String(pan));
    knob.setAttribute("aria-valuetext", trackPanLabel(pan));
    knob.title = `声像 ${trackPanLabel(pan)} · 拖动调整 · 双击回中`;

    const readout = knob.parentElement?.querySelector(".track-pan-readout");
    if (readout) readout.textContent = trackPanLabel(pan);
  }

  async function render() {
    const token = ++renderToken;
    const p = store.project;
    projectName.textContent = p.name || "未命名工程";
    bpmInput.value = String(p.bpm);
    gridInput.value = String(p.gridDivision || 0.25);
    snapInput.checked = !!p.snap;
    loopInput.checked = Boolean(p.loop?.enabled);
    loopStartInput.value = String(p.loop?.startBeat ?? 0);
    loopEndInput.value = String(p.loop?.endBeat ?? 16);
    metronomeInput.checked = Boolean(p.metronome);
    const midiSettings = midiRecordingSettings();
    midiPunchInput.checked = Boolean(midiSettings.punchEnabled);
    midiOverdubInput.checked = midiSettings.overdub !== false;
    midiPunchStartInput.value = String(midiSettings.punchStartBeat);
    midiPunchEndInput.value = String(midiSettings.punchEndBeat);
    midiPreRollInput.value = String(midiSettings.preRollBeats);
    const midiSync = midiSyncSettings();
    midiClockInput.checked = midiSync.clockEnabled;
    midiStartDelayInput.value = String(midiSync.startDelayMs);
    midiOutputLatencyInput.value = String(midiSync.outputLatencyMs);
    midiCalibrationRunsInput.value = String(Math.max(1, Math.min(8, Number(midiCalibrationRunsInput.value) || 3)));
    updateMidiCalibrationStatus();
    updateMidiOutputOptions();
    updateAudioInputUi();
    updateMidiRecordUi();
    masterGain.value = String(p.master?.volume ?? 0.9);
    masterReadout.textContent = `${Math.round((p.master?.volume ?? 0.9) * 100)}%`;
    document.documentElement.style.setProperty(
      "--px-per-beat",
      `${pxPerBeat()}px`
    );

    renderAutomationToolbar();
    renderRuler();
    chordTimeline.render();
    sectionTimeline.render();
    renderMixerView(p);
    headersEl.innerHTML = "";
    tracksEl.innerHTML = "";
    const displayTimelineBeats = effectiveTimelineBeats(p);
    tracksEl.style.width = `${beatToPx(displayTimelineBeats)}px`;
    tracksEl.style.setProperty("--px-per-beat", `${pxPerBeat()}px`);

    const spacer = document.createElement("div");
    spacer.style.height = "26px";
    spacer.style.borderBottom = "1px solid #2e2e32";
    headersEl.appendChild(spacer);

    for (const track of p.tracks) {
      const head = document.createElement("div");
      const trackAutomationActive = automationMode && p.selectedTrackId === track.id;
      const frozen = track.freezeState?.status === "frozen";
      const freezing = freezingTrackId === track.id;
      head.className = `track-header${p.selectedTrackId === track.id ? " selected" : ""}${trackHeight() < 95 ? " compact" : ""}${frozen ? " frozen" : ""}${trackAutomationActive ? " automation-active" : ""}`;
      head.dataset.trackId = track.id;
      head.dataset.trackHeight = String(trackHeight());
      head.style.height = `${trackHeight()}px`;
      head.innerHTML = `
        <div class="title">${escapeHtml(track.name)}</div>
        <div class="track-toggles">
          <button type="button" data-mute="${track.id}" class="${track.mute ? "active" : ""}" title="Mute">M</button>
          <button type="button" data-solo="${track.id}" class="${track.solo ? "active" : ""}" title="Solo">S</button>
          <button type="button" data-delete-track="${track.id}" title="删除音轨">删轨</button>
        </div>
        <div class="mix track-mix-controls">
          <label class="track-volume-control" title="音量">
            <span class="track-mix-label">音量</span>
            <input
              class="track-volume-slider"
              type="range"
              min="0"
              max="1"
              step="0.01"
              data-vol="${track.id}"
              value="${track.volume}"
              style="--track-volume-pct:${Math.round(Math.max(0, Math.min(1, Number(track.volume) || 0)) * 100)}%"
              aria-label="${escapeHtml(track.name)}音量"
            />
          </label>
          <label class="track-pan-control">
            <span class="track-mix-label">声像</span>
            <span
              class="track-pan-knob"
              role="slider"
              tabindex="0"
              data-pan-knob="${track.id}"
              data-pan-value="${clampTrackPanValue(track.pan)}"
              aria-label="${escapeHtml(track.name)}声像"
              aria-valuemin="-1"
              aria-valuemax="1"
              aria-valuenow="${clampTrackPanValue(track.pan)}"
              aria-valuetext="${trackPanLabel(track.pan)}"
              title="声像 ${trackPanLabel(track.pan)} · 拖动调整 · 双击回中"
              style="--pan-angle:${clampTrackPanValue(track.pan) * 132}deg"
            >
              <span class="track-pan-knob-indicator" aria-hidden="true"></span>
            </span>
            <span class="track-pan-readout">${trackPanLabel(track.pan)}</span>
          </label>
        </div>
        <details class="track-header-more" ${expandedTrackMore.has(track.id) ? "open" : ""}>
          <summary>更多</summary>
          <button type="button" class="freeze-track-button${frozen ? " frozen" : ""}" data-freeze-track="${track.id}" ${track.kind === "bus" && !frozen ? "disabled" : ""} title="${freezing ? "取消冻结" : frozen ? "解冻并恢复原始音轨" : "冻结当前音轨并保留可解冻快照"}">${freezing ? "取消冻结" : frozen ? "解冻" : "冻结"}</button>
          <div class="mix track-more-row track-more-plugins">
            <span class="track-more-label">插件</span>
            <select data-fx="${track.id}">
              <option value="">+</option>
              ${effectOptionsHtml()}
            </select>
            <span class="track-effect-links">${formatEffectNames(track.effects)}</span>
          </div>
          <div class="mix track-more-row">
            <span class="track-more-label">${track.kind === "bus" ? "总线路由" : "路由"}</span>
            <select data-bus="${track.id}" aria-label="${escapeHtml(track.name)}路由">
              <option value="">主输出</option>
              ${busRouteOptions(track, p.tracks.filter((item) => item.kind === "bus"))
                .map((bus) => `<option value="${bus.id}" ${track.busId === bus.id ? "selected" : ""}>${escapeHtml(bus.name)}</option>`)
                .join("")}
            </select>
          </div>
        </details>
        <div class="meter track-meter" data-track-meter="${track.id}">
          <span class="meter-fill"></span>
        </div>
      `;
      const moreDetails = head.querySelector(".track-header-more");
      head.classList.toggle("more-open", Boolean(moreDetails?.open));
      moreDetails?.addEventListener("toggle", () => {
        head.classList.toggle("more-open", moreDetails.open);
        if (moreDetails.open) expandedTrackMore.add(track.id);
        else expandedTrackMore.delete(track.id);
      });
      headersEl.appendChild(head);

      const lane = document.createElement("div");
      const isDragTarget = dragState?.edge === "move" && dragState.previewTrackId === track.id;
      const isInvalidDragTarget = isDragTarget && dragState.previewInvalid;
      lane.className =
        "track-lane" +
        (track.kind === "midi" ? " midi-track-lane" : "") +
        (p.selectedTrackId === track.id ? " selected" : "") +
        (trackAutomationActive ? " automation-active" : "") +
        (isDragTarget && !isInvalidDragTarget ? " drop-target" : "") +
        (isInvalidDragTarget ? " drop-invalid" : "");
      lane.dataset.trackId = track.id;
      lane.style.height = `${trackHeight()}px`;
      lane.style.width = `${beatToPx(displayTimelineBeats)}px`;
      lane.style.setProperty("--px-per-beat", `${pxPerBeat()}px`);
      const rawGridPx = beatToPx(p.gridDivision || 0.25);
      // 缩得很远时隐藏过密的细网格，只保留小节线，避免形成“电视雪花”。
      lane.style.setProperty("--grid-line-color", rawGridPx >= 3 ? "rgba(255, 255, 255, 0.045)" : "transparent");
      lane.style.setProperty("--grid-px", `${Math.max(3, rawGridPx)}px`);
      lane.style.setProperty("--bar-px", `${Math.max(1, beatToPx((p.timeSignature || [4, 4])[0]))}px`);

      lane.addEventListener("dragover", (e) => {
        const clipId = e.dataTransfer.getData("application/x-chatdaw-clip-id");
        if (!e.dataTransfer.getData("text/file-id") && !hasImportableFiles(e.dataTransfer) && !clipId) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = hasImportableFiles(e.dataTransfer) ? "copy" : "move";
        lane.classList.add("drop-ready");
      });
      lane.addEventListener("pointerdown", (e) => onLaneRangeDown(e, lane, track));
      lane.addEventListener("mousedown", (e) => {
        if (!trackRangeState) onLaneRangeDown(e, lane, track);
      });
      head.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        store.project.selectedTrackId = track.id;
        store.emit({ history: false });
        showTrackContextMenu(track, e.clientX, e.clientY);
      });
      lane.addEventListener("dragleave", (e) => {
        e.stopPropagation();
        if (lane.contains(e.relatedTarget)) return;
        lane.classList.remove("drop-ready");
      });
      lane.addEventListener("drop", async (e) => {
        e.preventDefault();
        e.stopPropagation();
        lane.classList.remove("drop-ready");
        const fileId = e.dataTransfer.getData("text/file-id");
        const clipId = e.dataTransfer.getData("application/x-chatdaw-clip-id");
        const rect = lane.getBoundingClientRect();
        const x = e.clientX - rect.left + scrollEl.scrollLeft;
        const startBeat = snapBeat(store, pxToBeat(x));
        if (hasImportableFiles(e.dataTransfer)) {
          if (track.kind === "bus") {
            notifyInfo("总线用于汇总轨道，不能直接放置音频片段");
            return;
          }
          await importFilesToTrack(e.dataTransfer.files, track.id, startBeat);
          return;
        }
        if (clipId) {
          const found = store.findClip(clipId);
          if (!found || track.kind === "bus") {
            notifyInfo("总线用于汇总轨道，不能直接放置音频片段");
            return;
          }
          moveSelectedClips(store, {
            clipId,
            startBeat,
            trackId: track.id,
          });
          notifySuccess(`已移动片段到${track.name}`);
          return;
        }
        if (!fileId) return;
        addClipToTrack(store, engine, { fileId, trackId: track.id, startBeat });
      });

      const overlapIds = new Set();
      const sortedClips = track.clips.slice().sort((a, b) => a.startBeat - b.startBeat);
      for (let index = 1; index < sortedClips.length; index++) {
        const previous = sortedClips[index - 1];
        const current = sortedClips[index];
        const previousEnd = previous.startBeat + engine.secToBeats(previous.durationSec);
        if (current.startBeat < previousEnd - 0.000001) {
          overlapIds.add(previous.id);
          overlapIds.add(current.id);
        }
      }
      for (const clip of track.clips) {
        const file = store.getFile(clip.fileId);
        const missingResource = !file?.objectUrl || file.resourceStatus === "missing";
        const midiResource = isMidiFile(file);
        const color = colorForId(clip.fileId);
        const el = document.createElement("div");
        const selectedClipIds = p.selectedClipIds || [];
        el.className =
          "clip" +
          (selectedClipIds.includes(clip.id) ? " selected" : "") +
          (missingResource ? " missing-resource" : "") +
          (overlapIds.has(clip.id) ? " overlap" : "") +
          (dragState?.clipId === clip.id ? " is-dragging" : "") +
          (dragState?.clipId === clip.id && dragState.edge === "slip" ? " slip" : "");
        if (midiResource) el.classList.add("midi-file-clip");
        el.style.left = `${beatToPx(clip.startBeat)}px`;
        el.style.width = `${Math.max(
          16,
          beatToPx(engine.secToBeats(clip.durationSec))
        )}px`;
        el.style.height = `${Math.max(32, trackHeight() - 16)}px`;
        el.style.background = `linear-gradient(180deg, ${color}f2 0%, ${color}cf 100%)`;
        if (missingResource) el.title = "素材数据缺失，请从左侧重新导入同一音频文件";
        else if (overlapIds.has(clip.id)) el.title = "片段与同轨其他片段重叠";
        // 片段移动统一由 Pointer/Mouse 处理，避免原生 HTML5 拖拽抢走音频片段手势。
        el.draggable = false;
        const canvas = document.createElement("canvas");
        const transientMarkers = (clip.transientMarkers || [])
          .filter((marker) => {
            const time = Number(marker?.timeSec) || 0;
            return time >= (Number(clip.offsetSec) || 0) && time <= (Number(clip.offsetSec) || 0) + clipSourceDurationSec(clip);
          })
          .slice(0, 24)
          .map((marker) => {
            const timelineOffset = (Number(marker.timeSec) - (Number(clip.offsetSec) || 0)) / clipPlaybackRate(clip);
            const position = Math.max(0, Math.min(100, timelineOffset / Math.max(0.01, Number(clip.durationSec) || 0.01) * 100));
            return `<span class="clip-transient-marker" style="left:${position}%" title="瞬态 ${Number(marker.timeSec).toFixed(3)} 秒"></span>`;
          }).join("");
        const analysisChordMarkers = renderClipAnalysisChordMarkers(file?.musicAnalysis, clip);
        el.innerHTML = `
          <div class="handle left" data-edge="left"></div>
          <div class="clip-fade fade-in" aria-hidden="true"></div>
          <div class="label">${escapeHtml(missingResource ? `缺失：${shortName(file?.name || clip.fileId)}` : midiResource ? `MIDI：${shortName(file?.name || clip.fileId)}` : shortName(file?.name || clip.fileId))}</div>
          ${analysisChordMarkers}
          ${transientMarkers}
          <div class="clip-fade fade-out" aria-hidden="true"></div>
          <div class="handle right" data-edge="right"></div>
        `;
        el.insertBefore(canvas, el.firstChild);
        const fadeIn = el.querySelector(".fade-in");
        const fadeOut = el.querySelector(".fade-out");
        const clipDuration = Math.max(0.01, Number(clip.durationSec) || 0.01);
        fadeIn.style.width = `${Math.min(50, (Number(clip.fadeInSec) || 0) / clipDuration * 100)}%`;
        fadeOut.style.width = `${Math.min(50, (Number(clip.fadeOutSec) || 0) / clipDuration * 100)}%`;
        let lastPointerDownAt = 0;
        el.addEventListener("pointerdown", (e) => {
          lastPointerDownAt = performance.now();
          if (usesRangeTool(e)) onLaneRangeDown(e, lane, track, { allowClip: true });
          else onClipDown(e, track, clip);
        });
        el.addEventListener("contextmenu", (e) => {
          e.preventDefault();
          e.stopPropagation();
          selectClip(store, clip.id, { additive: e.metaKey || e.ctrlKey });
          hideTrackContextMenu();
          showClipContextMenu(clip, e.clientX, e.clientY);
        });
        el.addEventListener("mousedown", (e) => {
          if (performance.now() - lastPointerDownAt < 50) return;
          if (usesRangeTool(e)) onLaneRangeDown(e, lane, track, { allowClip: true });
          else onClipDown(e, track, clip);
        });
        el.addEventListener("dragstart", (e) => {
          selectClip(store, clip.id, {
            additive: e.metaKey || e.ctrlKey,
            range: e.shiftKey,
          });
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("application/x-chatdaw-clip-id", clip.id);
          e.dataTransfer.setData("text/plain", clip.id);
        });
        el.addEventListener("dragend", () => {
          clearClipDropPreview();
          document.querySelectorAll(".track-lane.drop-ready").forEach((target) => target.classList.remove("drop-ready"));
        });
        lane.appendChild(el);
        if (!midiResource) paintClipWave(canvas, clip, color);
      }

      if (track.kind === "midi") renderMidiRegionsInLane(track, lane);

      const automationLane = renderAutomationLane(track, p);
      if (automationLane) lane.appendChild(automationLane);

      tracksEl.appendChild(lane);
    }

    selLabel.textContent = selectionLabel(store);
    renderTimeSelection();
    updateContextToolbar();

    updatePlayhead(engine.getPlayheadBeat());
    await renderBank(token);
    if (token === renderToken) {
      await renderInspector();
      if (pluginEditorState && !getPluginEditorContext()) closePluginEditor();
    }
  }

  async function importFilesToTrack(fileList, trackId, startBeat) {
    try {
      const allFiles = Array.from(fileList || []);
      const midiFiles = allFiles.filter(isMidiFile);
      const audioResult = allFiles.some((file) => !isMidiFile(file))
        ? await importAudioFiles(store, allFiles.filter((file) => !isMidiFile(file)))
        : { imported: [], skipped: 0 };
      const { imported, skipped } = audioResult;
      let nextBeat = startBeat;
      for (const file of imported) {
        addClipToTrack(store, engine, { fileId: file.id, trackId, startBeat: nextBeat });
        nextBeat += engine.secToBeats(file.durationSec || 0);
      }
      for (const file of midiFiles) await importMidiFile(store, file, { startBeat });
      const extra = skipped ? `，跳过 ${skipped} 个非音频文件` : "";
      notifySuccess(`已导入并上轨 ${imported.length} 个音频文件${midiFiles.length ? `；新增 ${midiFiles.length} 个 MIDI 音轨` : ""}${extra}`);
    } catch (err) {
      notifyError(`导入失败：${err.message}`);
    }
  }

  async function importFilesToNewTrack(fileList, startBeat) {
    try {
      const allFiles = Array.from(fileList || []);
      const midiFiles = allFiles.filter(isMidiFile);
      const audioResult = allFiles.some((file) => !isMidiFile(file))
        ? await importAudioFiles(store, allFiles.filter((file) => !isMidiFile(file)))
        : { imported: [], skipped: 0 };
      const { imported, skipped } = audioResult;
      let nextBeat = startBeat;
      for (const file of imported) {
        addClipToNewTrack(store, engine, { fileId: file.id, startBeat: nextBeat });
        nextBeat += engine.secToBeats(file.durationSec || 0);
      }
      for (const file of midiFiles) await importMidiFile(store, file, { startBeat });
      const extra = skipped ? `，跳过 ${skipped} 个非音频文件` : "";
      notifySuccess(`已导入并新建音轨上轨 ${imported.length} 个音频文件${midiFiles.length ? `；新增 ${midiFiles.length} 个 MIDI 音轨` : ""}${extra}`);
    } catch (err) {
      notifyError(`导入失败：${err.message}`);
    }
  }

  function onMidiRegionDown(event, track, region) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    selectMidiRegion(store, { trackId: track.id, regionId: region.id });
    const mode = event.target.closest("[data-midi-region-resize]") ? "resize" : "move";
    const state = {
      mode,
      trackId: track.id,
      regionId: region.id,
      startX: event.clientX,
      startY: event.clientY,
      originalStart: region.startBeat,
      originalDuration: region.durationBeats,
      targetTrackId: track.id,
      moved: false,
    };

    const onMove = (moveEvent) => {
      const dx = moveEvent.clientX - state.startX;
      const dy = moveEvent.clientY - state.startY;
      state.moved ||= Math.hypot(dx, dy) > 3;
      if (!state.moved) return;
      const current = tracksEl.querySelector(`[data-midi-region-id="${CSS.escape(state.regionId)}"]`);
      if (state.mode === "resize") {
        const duration = Math.max(Number(store.project.gridDivision) || 0.25, snapBeat(store, state.originalDuration + pxToBeat(dx)));
        if (current) current.style.width = `${Math.max(18, beatToPx(duration))}px`;
      } else {
        const startBeat = snapBeatForPointer(state.originalStart + pxToBeat(dx), moveEvent);
        const hit = trackAtClientY(moveEvent.clientY);
        state.targetTrackId = hit?.track?.kind === "midi" ? hit.track.id : state.trackId;
        if (current) {
          current.style.left = `${beatToPx(startBeat)}px`;
          current.style.transform = `translateY(${state.targetTrackId === state.trackId ? 0 : dy}px)`;
          current.classList.toggle("invalid", Boolean(hit?.track && hit.track.kind !== "midi"));
        }
      }
      moveEvent.preventDefault();
    };

    const onUp = (upEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (!state.moved) return;
      const dx = upEvent.clientX - state.startX;
      if (state.mode === "resize") {
        resizeMidiRegion(store, {
          trackId: state.trackId,
          regionId: state.regionId,
          durationBeats: Math.max(Number(store.project.gridDivision) || 0.25, snapBeat(store, state.originalDuration + pxToBeat(dx))),
        });
        return;
      }
      moveMidiRegionToTrack(store, {
        trackId: state.trackId,
        targetTrackId: state.targetTrackId,
        regionId: state.regionId,
        startBeat: snapBeatForPointer(state.originalStart + pxToBeat(dx), upEvent),
      });
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  function onClipDown(e, track, clip) {
    e.preventDefault();
    e.stopPropagation();
    selectClip(store, clip.id, {
      additive: e.metaKey || e.ctrlKey,
      range: e.shiftKey,
    });

    const edge = e.target.dataset?.edge;
    const slip = !edge && e.altKey;
    dragState = {
      edge: slip ? "slip" : edge || "move",
      clipId: clip.id,
      startX: e.clientX,
      startY: e.clientY,
      origBeat: clip.startBeat,
      origOffset: clip.offsetSec,
      origDur: clip.durationSec,
      origSourceDur: clipSourceDurationSec(clip),
      origRate: clipPlaybackRate(clip),
      origTrackId: track.id,
      grabOffsetBeat: timelineBeatAtClientX(e.clientX) - clip.startBeat,
      previewTrackId: track.id,
      previewBeat: clip.startBeat,
      previewInvalid: false,
      previewNewTrack: false,
      groupStartOffset: 0,
      groupSpanBeat: engine.secToBeats(clip.durationSec),
      lastClientX: e.clientX,
      lastClientY: e.clientY,
      lastAltKey: e.altKey,
      lastCtrlKey: e.ctrlKey,
      moved: false,
    };

    if (dragState.edge === "move") {
      const selected = (store.project.selectedClipIds || [])
        .map((id) => store.findClip(id)?.clip)
        .filter(Boolean);
      const groupStart = Math.min(...selected.map((item) => item.startBeat), clip.startBeat);
      const groupEnd = Math.max(
        ...selected.map((item) => item.startBeat + engine.secToBeats(item.durationSec)),
        clip.startBeat + engine.secToBeats(clip.durationSec),
      );
      dragState.groupStartOffset = groupStart - clip.startBeat;
      dragState.groupSpanBeat = groupEnd - groupStart;
    }

    if (dragState.edge === "move") {
      createClipDropPreview(clip, track.id, clip.startBeat, dragState);
      startDragAutoScroll();
    }

    const onMove = (ev) => {
      if (!dragState) return;
      dragState.lastClientX = ev.clientX;
      dragState.lastClientY = ev.clientY;
      dragState.lastAltKey = ev.altKey;
      dragState.lastCtrlKey = ev.ctrlKey;
      const dx = ev.clientX - dragState.startX;
      const dBeats = pxToBeat(dx);
      const found = store.findClip(dragState.clipId);
      if (!found) return;
      dragState.moved ||= Math.abs(dx) > 3 || Math.abs(ev.clientY - dragState.startY) > 3;

      if (dragState.edge === "move") {
        refreshClipDragPreview(ev.clientX, ev.clientY, ev);
      } else if (dragState.edge === "slip") {
        const file = store.getFile(found.clip.fileId);
        const maxOffset = Math.max(0, (Number(file?.durationSec) || dragState.origOffset + dragState.origDur) - dragState.origDur);
        const nextOffset = Math.max(0, Math.min(maxOffset, dragState.origOffset + engine.beatsToSec(dBeats)));
        slipClip(store, { clipId: dragState.clipId, offsetSec: nextOffset, history: false });
      } else if (dragState.edge === "left") {
        const newStart = snapBeatForPointer(dragState.origBeat + dBeats, ev);
        const deltaTimelineSec = engine.beatsToSec(newStart - dragState.origBeat);
        const deltaSourceSec = deltaTimelineSec * dragState.origRate;
        const newOffset = dragState.origOffset + deltaSourceSec;
        const newDur = dragState.origDur - deltaTimelineSec;
        const newSourceDur = dragState.origSourceDur - deltaSourceSec;
        if (newDur > 0.05 && newOffset >= 0) {
          found.clip.startBeat = newStart;
          trimClip(store, {
            clipId: dragState.clipId,
            offsetSec: newOffset,
            durationSec: newDur,
            sourceDurationSec: newSourceDur,
            history: false,
          });
        }
      } else if (dragState.edge === "right") {
        const newDurBeats = engine.secToBeats(dragState.origDur) + dBeats;
        const newDur = Math.max(0.05, engine.beatsToSec(newDurBeats));
        trimClip(store, {
          clipId: dragState.clipId,
          durationSec: newDur,
          sourceDurationSec: dragState.origSourceDur * (newDur / dragState.origDur),
          history: false,
        });
      }
    };

    const onUp = () => {
      const finished = dragState;
      if (finished?.edge === "move" && finished.moved && !finished.previewInvalid) {
        let targetTrackId = finished.previewTrackId;
        if (finished.previewNewTrack) {
          const audioCount = store.project.tracks.filter((item) => item.kind === "audio").length;
          targetTrackId = createTrack(store, `音轨 ${audioCount + 1}`, { emit: false }).id;
        }
        if (targetTrackId) {
          moveSelectedClips(store, {
            clipId: finished.clipId,
            startBeat: finished.previewBeat,
            trackId: targetTrackId,
          });
        }
      }
      if (finished?.moved && ["left", "right", "slip"].includes(finished.edge)) {
        const found = store.findClip(finished.clipId);
        if (found) {
          if (finished.edge === "slip") {
            slipClip(store, { clipId: finished.clipId, offsetSec: found.clip.offsetSec });
          } else if (finished.edge === "right" && rippleMode) {
            rippleTrimClip(store, {
              clipId: finished.clipId,
              durationSec: found.clip.durationSec,
              fromDurationSec: finished.origDur,
            });
          } else {
            trimClip(store, {
              clipId: finished.clipId,
              offsetSec: found.clip.offsetSec,
              durationSec: found.clip.durationSec,
            });
          }
        }
      }
      stopDragAutoScroll();
      clearClipDropPreview();
      dragState = null;
      store.emit({ history: false });
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("pointercancel", onUp);
      window.removeEventListener("blur", onUp);
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("mouseup", onUp);
      document.removeEventListener("pointercancel", onUp);
    };
    // 片段选中会触发重绘，不能在旧片段节点上继续申请 pointer capture。
    // 拖拽生命周期由下方 window/document 监听接管，离开片段边界仍可连续移动。
    window.addEventListener("pointermove", onMove);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("pointercancel", onUp);
    window.addEventListener("blur", onUp);
    document.addEventListener("pointermove", onMove);
    document.addEventListener("mousemove", onMove);
    document.addEventListener("pointerup", onUp);
    document.addEventListener("mouseup", onUp);
    document.addEventListener("pointercancel", onUp);
  }

  function createClipDropPreview(clip, trackId, startBeat, state = null) {
    clearClipDropPreview();
    const preview = document.createElement("div");
    preview.className = "clip-drop-preview";
    preview.innerHTML = `<span>${formatBars(startBeat)}</span>`;
    tracksEl.appendChild(preview);
    updateClipDropPreview(clip, trackId, startBeat, {
      groupStartOffset: state?.groupStartOffset || 0,
      groupSpanBeat: state?.groupSpanBeat,
    });
  }

  function updateClipDropPreview(clip, trackId, startBeat, { invalid = false, newTrack = false, groupStartOffset = 0, groupSpanBeat = null } = {}) {
    const preview = tracksEl.querySelector(".clip-drop-preview");
    if (!preview) return;
    const trackIndex = newTrack
      ? store.project.tracks.length
      : Math.max(0, store.project.tracks.findIndex((item) => item.id === trackId));
    preview.style.left = `${beatToPx(Math.max(0, startBeat + groupStartOffset))}px`;
    preview.style.top = `${trackIndex * trackHeight() + 8}px`;
    preview.style.width = `${Math.max(16, beatToPx(groupSpanBeat ?? engine.secToBeats(clip.durationSec)))}px`;
    preview.style.height = `${Math.max(32, trackHeight() - 16)}px`;
    preview.classList.toggle("invalid", invalid);
    preview.classList.toggle("new-track", newTrack);
    preview.querySelector("span").textContent = invalid
      ? "不能放到总线"
      : newTrack
        ? `新音轨 · ${formatBars(startBeat)}`
        : formatBars(startBeat);
    tracksEl.style.minHeight = newTrack
      ? `${(store.project.tracks.length + 1) * trackHeight()}px`
      : "100%";
  }

  function clearClipDropPreview() {
    tracksEl.querySelector(".clip-drop-preview")?.remove();
    tracksEl.style.minHeight = "100%";
  }

  function refreshClipDragPreview(clientX, clientY, event = {}) {
    if (!dragState || dragState.edge !== "move") return;
    const found = store.findClip(dragState.clipId);
    if (!found) return;
    const nextBeat = snapBeatForPointer(
      timelineBeatAtClientX(clientX) - dragState.grabOffsetBeat,
      event,
    );
    const hit = trackAtClientY(clientY);
    const targetTrack = hit?.track || null;
    const newTrackTarget = !targetTrack && isNewTrackDropTarget(clientY);
    dragState.previewTrackId = targetTrack?.id || null;
    dragState.previewBeat = nextBeat;
    dragState.previewInvalid = targetTrack?.kind === "bus";
    dragState.previewNewTrack = newTrackTarget;
    dragState.moved ||= Math.hypot(clientX - dragState.startX, clientY - dragState.startY) > 3;
    updateClipDropPreview(found.clip, targetTrack?.id || null, nextBeat, {
      invalid: dragState.previewInvalid,
      newTrack: newTrackTarget,
      groupStartOffset: dragState.groupStartOffset,
      groupSpanBeat: dragState.groupSpanBeat,
    });
  }

  function startDragAutoScroll() {
    if (dragAutoScrollFrame || !dragState) return;
    const tick = () => {
      dragAutoScrollFrame = 0;
      if (!dragState || dragState.edge !== "move") return;
      const beforeX = scrollEl.scrollLeft;
      const beforeY = scrollEl.scrollTop;
      autoScrollTimelineDuringDrag(dragState.lastClientX, dragState.lastClientY);
      if (beforeX !== scrollEl.scrollLeft || beforeY !== scrollEl.scrollTop) {
        refreshClipDragPreview(dragState.lastClientX, dragState.lastClientY, {
          altKey: dragState.lastAltKey,
          ctrlKey: dragState.lastCtrlKey,
        });
      }
      dragAutoScrollFrame = window.requestAnimationFrame(tick);
    };
    dragAutoScrollFrame = window.requestAnimationFrame(tick);
  }

  function stopDragAutoScroll() {
    if (!dragAutoScrollFrame) return;
    window.cancelAnimationFrame(dragAutoScrollFrame);
    dragAutoScrollFrame = 0;
  }

  function isNewTrackDropTarget(clientY) {
    const lanes = Array.from(tracksEl.querySelectorAll(".track-lane"));
    const lastLane = lanes.at(-1);
    const scrollRect = scrollEl.getBoundingClientRect();
    const lowerEdge = lastLane?.getBoundingClientRect().bottom ?? scrollRect.top + 26;
    return clientY > lowerEdge && clientY <= scrollRect.bottom;
  }

  function autoScrollTimelineDuringDrag(clientX, clientY) {
    const rect = scrollEl.getBoundingClientRect();
    const edge = 52;
    const maxStep = 22;
    if (clientX < rect.left + edge) {
      scrollEl.scrollLeft -= Math.ceil((rect.left + edge - clientX) / edge * maxStep);
    } else if (clientX > rect.right - edge) {
      scrollEl.scrollLeft += Math.ceil((clientX - (rect.right - edge)) / edge * maxStep);
    }
    if (clientY < rect.top + edge) {
      scrollEl.scrollTop -= Math.ceil((rect.top + edge - clientY) / edge * maxStep);
    } else if (clientY > rect.bottom - edge) {
      scrollEl.scrollTop += Math.ceil((clientY - (rect.bottom - edge)) / edge * maxStep);
    }
  }

  function trackAtClientY(clientY) {
    const lanes = Array.from(tracksEl.querySelectorAll(".track-lane"));
    for (const lane of lanes) {
      const rect = lane.getBoundingClientRect();
      if (clientY < rect.top || clientY > rect.bottom) continue;
      const track = store.project.tracks.find((item) => item.id === lane.dataset.trackId);
      if (track) return { lane, track };
    }
    return null;
  }

  function onLaneRangeDown(e, lane, track, { allowClip = false } = {}) {
    if ((!allowClip && e.target.closest(".clip")) || e.button !== 0) return;
    if (trackRangeState) return;
    e.preventDefault();
    const rect = lane.getBoundingClientRect();
    const startX = e.clientX - rect.left + scrollEl.scrollLeft;
    const startBeat = snapBeatForPointer(pxToBeat(startX), e);
    trackRangeState = {
      pointerId: interactionPointerId(e),
      lane,
      track,
      startX,
      startBeat,
      moved: false,
    };
    store.project.selectedClipIds = [];
    store.project.selectedClipId = null;
    store.project.selectedTrackId = track.id;

    const onMove = (ev) => {
      if (!trackRangeState || !matchesInteractionEvent(trackRangeState, ev)) return;
      const currentX = ev.clientX - rect.left + scrollEl.scrollLeft;
      if (Math.abs(currentX - trackRangeState.startX) > 4) trackRangeState.moved = true;
      if (!trackRangeState.moved) return;
      const beat = snapBeatForPointer(pxToBeat(currentX), ev);
      const startBeat = Math.min(trackRangeState.startBeat, beat);
      const endBeat = Math.max(trackRangeState.startBeat, beat);
      store.project.timeSelection = {
        enabled: endBeat > startBeat,
        startBeat,
        endBeat,
        scope: "track",
        trackId: track.id,
      };
      renderTimeSelection();
      ev.preventDefault();
    };
    const onUp = (ev) => {
      if (!trackRangeState || !matchesInteractionEvent(trackRangeState, ev)) return;
      const moved = trackRangeState.moved;
      const selection = store.project.timeSelection;
      trackRangeState = null;
      if (moved && selection?.enabled) setTimeSelection(store, selection);
      else {
        clearTimeSelection(store);
        store.project.selectedTrackId = track.id;
        store.emit({ history: false });
      }
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }

  function updatePlayhead(beat) {
    const playheadX = beatToPx(beat);
    playheadEl.style.left = `${playheadX}px`;
    playheadEl.style.height = `${26 + store.project.tracks.length * trackHeight()}px`;
    readout.textContent = formatBars(beat);
    playBtn.textContent = engine.playing ? "⏸" : "▶";
    updatePianoPlayback(beat);
    if (engine.playing && scrollEl.clientWidth > 0) {
      const left = scrollEl.scrollLeft;
      const right = left + scrollEl.clientWidth;
      const margin = Math.min(96, scrollEl.clientWidth * 0.12);
      if (playheadX < left + margin || playheadX > right - margin) {
        scrollEl.scrollLeft = Math.max(0, playheadX - scrollEl.clientWidth * 0.25);
      }
    }
  }


  function setPlayheadFromClientX(clientX, event) {
    engine.setPlayheadBeat(snapBeatForPointer(timelineBeatAtClientX(clientX), event));
  }

  function interactionPointerId(event) {
    return typeof event.pointerId === "number" ? event.pointerId : null;
  }

  function matchesInteractionEvent(state, event) {
    const isPointerEvent = event.type.startsWith("pointer");
    if (state.pointerId === null) return !isPointerEvent;
    return isPointerEvent && state.pointerId === event.pointerId;
  }

  function beginPlayheadDrag(e) {
    if (e.type === "mousedown" && e.button !== 0) return;
    if (playheadDragState) return;
    e.preventDefault();
    e.stopPropagation();
    const pointerId = interactionPointerId(e);
    playheadDragState = { pointerId };
    if (pointerId !== null) playheadEl.setPointerCapture?.(pointerId);
    setPlayheadFromClientX(e.clientX, e);
  }

  function movePlayheadDrag(e) {
    if (!playheadDragState || !matchesInteractionEvent(playheadDragState, e)) return;
    e.preventDefault();
    engine.setPlayheadBeat(snapBeatForPointer(timelineBeatAtClientX(e.clientX), e));
  }

  function finishPlayheadDrag(e) {
    if (!playheadDragState || !matchesInteractionEvent(playheadDragState, e)) return;
    const pointerId = playheadDragState.pointerId;
    playheadDragState = null;
    if (pointerId !== null) playheadEl.releasePointerCapture?.(pointerId);
  }

  playheadEl.addEventListener("pointerdown", beginPlayheadDrag);
  playheadEl.addEventListener("mousedown", (e) => {
    if (!playheadDragState) beginPlayheadDrag(e);
  });
  playheadGrip?.addEventListener("pointerdown", beginPlayheadDrag);
  playheadGrip?.addEventListener("mousedown", beginPlayheadDrag);
  const delegatedPlayheadDown = (e) => {
    if (playheadDragState || !e.target?.closest?.("#playhead")) return;
    beginPlayheadDrag(e);
  };
  document.addEventListener("pointerdown", delegatedPlayheadDown, true);
  document.addEventListener("mousedown", delegatedPlayheadDown, true);
  playheadEl.addEventListener("pointermove", movePlayheadDrag);
  playheadEl.addEventListener("pointerup", finishPlayheadDrag);
  playheadEl.addEventListener("pointercancel", finishPlayheadDrag);
  document.addEventListener("mousemove", movePlayheadDrag);
  document.addEventListener("mouseup", finishPlayheadDrag);
  window.addEventListener("mousemove", movePlayheadDrag);
  window.addEventListener("mouseup", finishPlayheadDrag);
  window.addEventListener("blur", () => {
    if (playheadDragState?.pointerId === null) playheadDragState = null;
  });

  function beginRulerSelection(e) {
    if (e.button !== 0) return;
    if (rulerSelectionState) return;
    e.preventDefault();
    e.stopPropagation();
    const beat = snapBeatForPointer(timelineBeatAtClientX(e.clientX), e);
    const pointerId = interactionPointerId(e);
    rulerSelectionState = { pointerId, startBeat: beat, startX: e.clientX, moved: false };
    if (pointerId !== null) rulerEl.setPointerCapture?.(pointerId);
    engine.setPlayheadBeat(beat);
  }

  function moveRulerSelection(e) {
    if (!rulerSelectionState || !matchesInteractionEvent(rulerSelectionState, e)) return;
    const beat = snapBeatForPointer(timelineBeatAtClientX(e.clientX), e);
    if (Math.abs(e.clientX - rulerSelectionState.startX) > 4) rulerSelectionState.moved = true;
    if (rulerSelectionState.moved) {
      const startBeat = Math.min(rulerSelectionState.startBeat, beat);
      const endBeat = Math.max(rulerSelectionState.startBeat, beat);
      store.project.timeSelection = { enabled: endBeat > startBeat, startBeat, endBeat, scope: "all", trackId: null };
      renderTimeSelection();
    } else {
      engine.setPlayheadBeat(beat);
    }
    e.preventDefault();
  }

  function finishRulerSelection(e) {
    if (!rulerSelectionState || !matchesInteractionEvent(rulerSelectionState, e)) return;
    const pointerId = rulerSelectionState.pointerId;
    if (rulerSelectionState.moved) {
      const selection = store.project.timeSelection;
      if (selection?.enabled) setTimeSelection(store, selection);
    } else {
      clearTimeSelection(store);
    }
    rulerSelectionState = null;
    if (pointerId !== null) rulerEl.releasePointerCapture?.(pointerId);
  }

  function cancelRulerSelection() {
    if (!rulerSelectionState) return;
    rulerSelectionState = null;
    clearTimeSelection(store);
  }

  rulerEl.addEventListener("pointerdown", beginRulerSelection);
  rulerEl.addEventListener("mousedown", (e) => {
    if (!rulerSelectionState) beginRulerSelection(e);
  });
  rulerEl.addEventListener("pointermove", moveRulerSelection);
  rulerEl.addEventListener("pointerup", finishRulerSelection);
  rulerEl.addEventListener("pointercancel", cancelRulerSelection);
  document.addEventListener("mousemove", moveRulerSelection);
  document.addEventListener("mouseup", finishRulerSelection);
  window.addEventListener("mousemove", moveRulerSelection);
  window.addEventListener("mouseup", finishRulerSelection);
  window.addEventListener("blur", cancelRulerSelection);

  engine.onTick = (beat) => {
    updatePlayhead(beat);
    maybeFinishPunch(beat);
  };
  engine.onMeters = (meters) => updateMeters(meters);
  engine.onPreviewState = (state) => {
    updateClipPreviewUi(state);
    if (String(state.mode || "").startsWith("mix-")) {
      if (mixPlanPreviewStatus) mixPlanPreviewStatus.textContent = state.message || "混音版本试听";
      renderMixPlanPanel();
    }
  };

  scrollEl.addEventListener("click", (e) => {
    if (e.target.closest(".clip")) return;
    if (store.project.selectedClipId || store.project.selectedClipIds?.length) {
      store.project.selectedClipId = null;
      store.project.selectedClipIds = [];
      store.emit({ history: false });
    }
    setPlayheadFromClientX(e.clientX);
  });

  window.addEventListener("chatdaw:zoom", (e) => {
    const { direction = 1, vertical = false, reset = false, scope = "timeline" } = e.detail || {};
    if (scope === "midi") {
      const track = store.project.tracks.find((item) => item.id === store.project.selectedTrackId && item.kind === "midi");
      if (!track) return;
      if (reset) setPianoView(track, { ...(track.midiEditorView || {}), beatWidth: 48, rowHeight: 20 });
      else zoomPianoRoll(track, vertical ? "y" : "x", direction, e.detail?.clientX);
      return;
    }
    if (reset) {
      resetTimelineZoom();
    } else if (vertical) {
      zoomVertical(direction);
    } else {
      zoomHorizontal(direction, e.detail?.clientX);
    }
  });

  window.addEventListener("chatdaw:midi-fit", () => {
    const track = store.project.tracks.find((item) => item.id === store.project.selectedTrackId && item.kind === "midi");
    if (track) setPianoView(track, track.midiEditorView || {}, { fit: true });
  });

  scrollEl.addEventListener("scroll", () => {
    if (scrollSyncing) return;
    scrollSyncing = true;
    headersEl.scrollTop = scrollEl.scrollTop;
    scrollSyncing = false;
  }, { passive: true });

  headersEl.addEventListener("scroll", () => {
    if (scrollSyncing) return;
    scrollSyncing = true;
    scrollEl.scrollTop = headersEl.scrollTop;
    scrollSyncing = false;
  }, { passive: true });

  scrollEl.addEventListener("wheel", (e) => {
    if (!e.metaKey && !e.ctrlKey) return;
    e.preventDefault();

    // Trackpad pinch is reported as ctrl+wheel on macOS. Keep the existing
    // direction mapping, but make each event a small continuous adjustment.
    if (e.ctrlKey && !e.metaKey) {
      const magnitude = Math.min(24, Math.abs(Number(e.deltaY) || 0));
      if (!magnitude) return;
      const direction = e.deltaY < 0 ? 1 : -1;
      const factor = Math.exp(direction * magnitude * 0.0015);
      if (e.shiftKey) zoomVerticalByFactor(factor, { history: false });
      else zoomHorizontalByFactor(factor, e.clientX, { history: false });
      return;
    }

    const direction = e.deltaY < 0 ? 1 : -1;
    if (e.shiftKey) zoomVertical(direction, { history: false });
    else zoomHorizontal(direction, e.clientX, { history: false });
  }, { passive: false });

  scrollEl.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "touch") return;
    touchPoints.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touchPoints.size !== 2) return;
    const points = [...touchPoints.values()];
    const centerX = points.reduce((sum, point) => sum + point.x, 0) / points.length;
    const rect = scrollEl.getBoundingClientRect();
    pinchState = {
      startDistance: Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y),
      startPxPerBeat: pxPerBeat(),
      anchorBeat: timelineBeatAtClientX(centerX),
      anchorOffset: centerX - rect.left,
    };
    e.preventDefault();
  });

  scrollEl.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "touch" || !touchPoints.has(e.pointerId)) return;
    touchPoints.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!pinchState || touchPoints.size < 2) return;
    const points = [...touchPoints.values()];
    const distance = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
    const factor = distance / Math.max(1, pinchState.startDistance);
    store.project.pxPerBeat = Math.max(2.5, Math.min(180, Math.round(pinchState.startPxPerBeat * factor * 100) / 100));
    store.emit({ history: false });
    restoreHorizontalZoomAnchor(pinchState.anchorBeat, pinchState.anchorOffset);
    e.preventDefault();
  }, { passive: false });

  function clearTouchPoint(e) {
    touchPoints.delete(e.pointerId);
    if (touchPoints.size < 2) pinchState = null;
  }

  scrollEl.addEventListener("pointerup", clearTouchPoint);
  scrollEl.addEventListener("pointercancel", clearTouchPoint);

  scrollEl.addEventListener("dragover", (e) => {
    if (!hasImportableFiles(e.dataTransfer) && !e.dataTransfer.getData("text/file-id")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    scrollEl.classList.add("drop-ready");
  });

  scrollEl.addEventListener("dragleave", (e) => {
    if (scrollEl.contains(e.relatedTarget)) return;
    scrollEl.classList.remove("drop-ready");
  });

  scrollEl.addEventListener("drop", async (e) => {
    const fileId = e.dataTransfer.getData("text/file-id");
    if ((!hasImportableFiles(e.dataTransfer) && !fileId) || e.target.closest(".track-lane")) return;
    e.preventDefault();
    scrollEl.classList.remove("drop-ready");
    const rect = tracksEl.getBoundingClientRect();
    const x = e.clientX - rect.left + scrollEl.scrollLeft;
    const beat = snapBeatForPointer(Math.max(0, pxToBeat(Number.isFinite(x) ? x : 0)), e);
    if (fileId) addClipToNewTrack(store, engine, { fileId, startBeat: beat });
    else await importFilesToNewTrack(e.dataTransfer.files, beat);
  });

  document.getElementById("panel-daw").addEventListener("dragover", (e) => {
    if (!hasImportableFiles(e.dataTransfer) && !e.dataTransfer.getData("text/file-id")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  });

  document.getElementById("panel-daw").addEventListener("drop", async (e) => {
    if (e.target.closest(".timeline-scroll")) return;
    const fileId = e.dataTransfer.getData("text/file-id");
    if (!hasImportableFiles(e.dataTransfer) && !fileId) return;
    e.preventDefault();
    if (fileId) addClipToNewTrack(store, engine, { fileId, startBeat: engine.getPlayheadBeat() });
    else await importFilesToNewTrack(e.dataTransfer.files, engine.getPlayheadBeat());
  });

  // Track Header controls must not commit on every `input`.
  // setTrackVolume / setTrackPan trigger store.emit() -> full render(), which
  // replaces the active control and interrupts pointer dragging.
  // During drag we update only the local visual state; `change`/pointerup commits.
  headersEl.addEventListener("input", (e) => {
    const vol = e.target.getAttribute("data-vol");
    if (!vol) return;

    const value = Math.max(0, Math.min(1, Number(e.target.value) || 0));
    e.target.style.setProperty("--track-volume-pct", `${Math.round(value * 100)}%`);
    e.target.title = `音量 ${Math.round(value * 100)}%`;
    engine.setTrackVolumeRealtime?.(vol, value);
  });

  // Logic-style Track Header pan knob.
  headersEl.addEventListener("pointerdown", (event) => {
    const knob = event.target.closest?.("[data-pan-knob]");
    if (!knob) return;

    event.preventDefault();
    event.stopPropagation();

    const pointerId = event.pointerId;
    const trackId = knob.getAttribute("data-pan-knob");
    const startX = event.clientX;
    const startY = event.clientY;
    const startValue = clampTrackPanValue(knob.dataset.panValue);
    let currentValue = startValue;

    knob.classList.add("dragging");
    knob.setPointerCapture?.(pointerId);

    const onMove = (moveEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      // Logic/DAW style: up/right increases, down/left decreases.
      const dx = moveEvent.clientX - startX;
      const dy = startY - moveEvent.clientY;
      const delta = (dx + dy) / 92;
      currentValue = clampTrackPanValue(Math.round((startValue + delta) * 100) / 100);
      updateTrackPanKnobVisual(knob, currentValue);
      engine.setTrackPanRealtime?.(trackId, currentValue);
    };

    const finish = (endEvent) => {
      if (endEvent.pointerId !== pointerId) return;
      knob.removeEventListener("pointermove", onMove);
      knob.removeEventListener("pointerup", finish);
      knob.removeEventListener("pointercancel", finish);
      knob.classList.remove("dragging");
      try { knob.releasePointerCapture?.(pointerId); } catch {}
      setTrackPan(store, trackId, currentValue);
    };

    knob.addEventListener("pointermove", onMove);
    knob.addEventListener("pointerup", finish);
    knob.addEventListener("pointercancel", finish);
  });

  headersEl.addEventListener("dblclick", (event) => {
    const knob = event.target.closest?.("[data-pan-knob]");
    if (!knob) return;
    event.preventDefault();
    event.stopPropagation();
    setTrackPan(store, knob.getAttribute("data-pan-knob"), 0);
  });

  headersEl.addEventListener("keydown", (event) => {
    const knob = event.target.closest?.("[data-pan-knob]");
    if (!knob) return;

    let next = clampTrackPanValue(knob.dataset.panValue);
    const fine = event.shiftKey ? 0.01 : 0.05;
    if (event.key === "ArrowLeft" || event.key === "ArrowDown") next -= fine;
    else if (event.key === "ArrowRight" || event.key === "ArrowUp") next += fine;
    else if (event.key === "Home" || event.key === "0") next = 0;
    else return;

    event.preventDefault();
    event.stopPropagation();
    next = clampTrackPanValue(Math.round(next * 100) / 100);
    updateTrackPanKnobVisual(knob, next);
    engine.setTrackPanRealtime?.(knob.getAttribute("data-pan-knob"), next);
  });

  headersEl.addEventListener("keyup", (event) => {
    const knob = event.target.closest?.("[data-pan-knob]");
    if (!knob) return;
    if (!["ArrowLeft", "ArrowDown", "ArrowRight", "ArrowUp", "Home", "0"].includes(event.key)) return;
    setTrackPan(
      store,
      knob.getAttribute("data-pan-knob"),
      clampTrackPanValue(knob.dataset.panValue),
    );
  });

  mixerChannels.addEventListener("input", (e) => {
    const volumeTrackId = e.target.getAttribute("data-mixer-volume");
    const panTrackId = e.target.getAttribute("data-mixer-pan");
    const sendTrackId = e.target.getAttribute("data-mixer-send");
    const sendReturnId = e.target.getAttribute("data-mixer-return");
    const sidechainAmountId = e.target.getAttribute("data-mixer-sidechain-amount");
    const sidechainAttackId = e.target.getAttribute("data-mixer-sidechain-attack");
    const sidechainReleaseId = e.target.getAttribute("data-mixer-sidechain-release");
    const sidechainWeightTrackId = e.target.getAttribute("data-mixer-sidechain-weight");
    const sidechainWeightSourceId = e.target.getAttribute("data-mixer-sidechain-source-id");
    const sidechainLowCutId = e.target.getAttribute("data-mixer-sidechain-low-cut");
    const sidechainHighCutId = e.target.getAttribute("data-mixer-sidechain-high-cut");
    const masterVolume = e.target.hasAttribute("data-mixer-master-volume");
    const masterCeiling = e.target.hasAttribute("data-mixer-master-ceiling");
    const masterRelease = e.target.hasAttribute("data-mixer-master-release");
    if (volumeTrackId) {
      engine.setTrackVolumeRealtime?.(volumeTrackId, e.target.value);
      setTrackVolume(store, volumeTrackId, e.target.value);
      const readout = mixerChannels.querySelector(`[data-mixer-volume-readout="${volumeTrackId}"]`);
      if (readout) readout.textContent = `${Math.round(Number(e.target.value) * 100)}%`;
    }
    if (panTrackId) {
      engine.setTrackPanRealtime?.(panTrackId, e.target.value);
      setTrackPan(store, panTrackId, e.target.value);
    }
    if (sendTrackId && sendReturnId) setTrackSend(store, sendTrackId, sendReturnId, e.target.value);
    if (sidechainAmountId) setTrackSidechain(store, { trackId: sidechainAmountId, amount: e.target.value });
    if (sidechainAttackId) setTrackSidechain(store, { trackId: sidechainAttackId, attack: e.target.value });
    if (sidechainReleaseId) setTrackSidechain(store, { trackId: sidechainReleaseId, release: e.target.value });
    if (sidechainWeightTrackId && sidechainWeightSourceId) setTrackSidechain(store, { trackId: sidechainWeightTrackId, sourceId: sidechainWeightSourceId, weight: e.target.value });
    if (sidechainLowCutId) setTrackSidechain(store, { trackId: sidechainLowCutId, lowCutHz: e.target.value });
    if (sidechainHighCutId) setTrackSidechain(store, { trackId: sidechainHighCutId, highCutHz: e.target.value });
    if (masterVolume) {
      setMasterVolume(store, e.target.value);
      engine.setMasterVolume(e.target.value);
      const readout = mixerChannels.querySelector("[data-mixer-master-readout]");
      if (readout) readout.textContent = `${Math.round(Number(e.target.value) * 100)}%`;
    }
    if (masterCeiling) {
      setMasterLimiter(store, { ceilingDb: e.target.value });
      engine.setMasterLimiter({ ceilingDb: e.target.value });
    }
    if (masterRelease) {
      setMasterLimiter(store, { release: e.target.value });
      engine.setMasterLimiter({ release: e.target.value });
    }
  });

  mixerChannels.addEventListener("change", (e) => {
    const addPluginTrackId = e.target.getAttribute("data-mixer-track");
    const addPluginId = e.target.hasAttribute("data-mixer-add-plugin") ? e.target.value : "";
    const trackId = e.target.getAttribute("data-mixer-bus");
    const sidechainTrackId = e.target.getAttribute("data-mixer-sidechain-source");
    const sidechainSourceId = e.target.getAttribute("data-mixer-sidechain-source-id");
    const sidechainEnabledId = e.target.getAttribute("data-mixer-sidechain-enabled");
    const sidechainEqId = e.target.getAttribute("data-mixer-sidechain-eq");
    const sidechainModeId = e.target.getAttribute("data-mixer-sidechain-mode");
    const sidechainProcessingId = e.target.getAttribute("data-mixer-sidechain-processing");
    const sidechainTargetId = e.target.getAttribute("data-mixer-sidechain-target");
    const masterLimiter = e.target.hasAttribute("data-mixer-master-limiter");
    if (addPluginTrackId && addPluginId) {
      try {
        addPluginToTrack(store, { trackId: addPluginTrackId, pluginId: addPluginId });
        const plugin = listEffectPlugins().find((item) => item.id === addPluginId);
        notifySuccess(`已向当前混音通道添加 ${plugin?.name || "效果器"}`);
      } catch (err) {
        notifyError(`添加效果器失败：${err.message}`);
      }
      return;
    }
    if (trackId) {
      try {
        setTrackBus(store, trackId, e.target.value || null);
        notifySuccess(e.target.value ? "已路由到总线" : "已路由到主输出");
      } catch (err) {
        notifyError(`设置总线失败：${err.message}`);
      }
    }
    if (sidechainTrackId && sidechainSourceId) {
      try {
        const target = store.project.tracks.find((item) => item.id === sidechainTrackId);
        const currentSources = Array.isArray(target?.sidechain?.sources) && target.sidechain.sources.length
          ? target.sidechain.sources
          : target?.sidechain?.sourceTrackId ? [{ trackId: target.sidechain.sourceTrackId, weight: 1 }] : [];
        const nextIds = currentSources.map((item) => item.trackId).filter((id) => id !== sidechainSourceId);
        if (e.target.checked) nextIds.push(sidechainSourceId);
        setTrackSidechain(store, {
          trackId: sidechainTrackId,
          sourceTrackIds: nextIds,
          enabled: e.target.checked || nextIds.length > 0,
        });
        notifySuccess(e.target.checked ? "已添加侧链源" : "已移除侧链源");
      } catch (err) {
        notifyError(`设置侧链失败：${err.message}`);
      }
    }
    if (sidechainEnabledId) {
      try {
        setTrackSidechain(store, { trackId: sidechainEnabledId, enabled: e.target.checked });
        notifySuccess(e.target.checked ? "侧链已启用" : "侧链已停用");
      } catch (err) {
        notifyError(`设置侧链状态失败：${err.message}`);
      }
    }
    if (sidechainEqId) {
      try {
        setTrackSidechain(store, { trackId: sidechainEqId, eqEnabled: e.target.checked });
        notifySuccess(e.target.checked ? "侧链 EQ 已启用" : "侧链 EQ 已停用");
      } catch (err) {
        notifyError(`设置侧链 EQ 失败：${err.message}`);
      }
    }
    if (sidechainModeId) {
      try {
        setTrackSidechain(store, { trackId: sidechainModeId, sourceMode: e.target.value });
      } catch (err) {
        notifyError(`设置侧链取样失败：${err.message}`);
      }
    }
    if (sidechainProcessingId) {
      try {
        setTrackSidechain(store, { trackId: sidechainProcessingId, mode: e.target.value });
        notifySuccess(e.target.value === "plugin-aux" ? "侧链将发送到目标插件 Aux" : "侧链将使用通用 Ducking");
      } catch (err) {
        notifyError(`设置侧链处理方式失败：${err.message}`);
      }
    }
    if (sidechainTargetId) {
      try {
        setTrackSidechain(store, { trackId: sidechainTargetId, targetEffectId: e.target.value || null });
        notifySuccess("已设置侧链目标插件");
      } catch (err) {
        notifyError(`设置侧链目标插件失败：${err.message}`);
      }
    }
    if (masterLimiter) {
      setMasterLimiter(store, { enabled: e.target.checked });
      engine.setMasterLimiter({ enabled: e.target.checked });
      notifySuccess(e.target.checked ? "Limiter 已开启" : "Limiter 已关闭");
    }
  });

  mixerChannels.addEventListener("click", (e) => {
    const source = e.target.closest("button");
    if (!source) return;
    const selectId = source.getAttribute("data-mixer-select");
    const muteId = source.getAttribute("data-mixer-mute");
    const soloId = source.getAttribute("data-mixer-solo");
    const openEffectId = source.getAttribute("data-mixer-open-effect");
    const effectTrackId = source.getAttribute("data-mixer-track");
    const addFxType = source.getAttribute("data-mixer-add-fx");
    const deleteReturnId = source.getAttribute("data-mixer-delete-return");
    try {
      if (selectId) {
        selectTrack(store, selectId);
        return;
      }
      if (muteId) {
        toggleTrackMute(store, muteId);
        return;
      }
      if (soloId) {
        toggleTrackSolo(store, soloId);
        return;
      }
      if (openEffectId && effectTrackId) {
        store.project.selectedClipId = null;
        store.project.selectedClipIds = [];
        if (store.project.tracks.some((track) => track.id === effectTrackId)) {
          selectTrack(store, effectTrackId);
        }
        openPluginEditor(openEffectId);
        return;
      }
      if (addFxType && effectTrackId) {
        selectTrack(store, effectTrackId);
        addEffect(store, effectTrackId, addFxType);
        notifySuccess(addFxType === "compressor" ? "已添加压缩器" : "已添加 EQ");
      }
      if (deleteReturnId) {
        deleteReturnTrack(store, deleteReturnId);
        notifySuccess("已删除 Return");
      }
    } catch (err) {
      notifyError(`混音器操作失败：${err.message}`);
    }
  });

  mixerOpenButton.addEventListener("click", () => setMixerOpen(!mixerOpen));
  mixerCloseButton.addEventListener("click", () => setMixerOpen(false));
  mixPlanToggleButton?.addEventListener("click", () => setMixPlanOpen(!mixPlanState.open));
  buildMixPlanButton?.addEventListener("click", () => {
    try {
      mixPlanState.options = buildMixPlanOptions(store, {
        targetLufs: Number(mixPlanTargetLufs?.value || -14),
      });
      const selectedProfile = mixPlanProfile?.value || mixPlanState.options.recommendedProfile;
      mixPlanState.plan = mixPlanState.options.plans.find((candidate) => candidate.profile === selectedProfile)
        || buildMixPlan(store, { targetLufs: Number(mixPlanTargetLufs?.value || -14), profile: selectedProfile });
      mixPlanState.revision = store.getRevision();
      mixPlanState.original = null;
      mixPlanState.proposed = null;
      mixPlanState.applied = null;
      mixPlanState.wasApplied = false;
      mixPlanState.difference = null;
      if (mixPlanPreviewStatus) mixPlanPreviewStatus.textContent = "方案已生成，选择版本试听";
      renderMixPlanPanel();
      notifySuccess(`已生成混音方案：${mixPlanState.plan.changes.length} 项调整`);
    } catch (error) {
      notifyError(`生成混音方案失败：${error.message}`);
    }
  });
  mixPlanOptions?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-mix-plan-profile]");
    if (!button || !mixPlanState.options?.plans) return;
    const candidate = mixPlanState.options.plans.find((item) => item.profile === button.dataset.mixPlanProfile);
    if (!candidate) return;
    mixPlanState.plan = candidate;
    mixPlanState.revision = store.getRevision();
    mixPlanState.original = null;
    mixPlanState.proposed = null;
    mixPlanState.applied = null;
    mixPlanState.wasApplied = false;
    mixPlanState.difference = null;
    if (mixPlanProfile) mixPlanProfile.value = candidate.profile;
    if (mixPlanPreviewStatus) mixPlanPreviewStatus.textContent = `已选择「${candidate.profileName}」方案，可试听或审阅建议`;
    renderMixPlanPanel();
  });
  applyMixPlanButton?.addEventListener("click", () => {
    if (!mixPlanState.plan) return notifyInfo("请先生成混音方案");
    if (mixPlanState.revision !== store.getRevision()) {
      mixPlanState.wasApplied = false;
      renderMixPlanPanel();
      return notifyInfo("工程已变化，请重新生成方案");
    }
    try {
      applyMixPlan(store, { plan: mixPlanState.plan });
      mixPlanState.wasApplied = true;
      mixPlanState.revision = store.getRevision();
      mixPlanState.proposed = null;
      mixPlanState.applied = null;
      mixPlanState.difference = null;
      if (mixPlanPreviewStatus) mixPlanPreviewStatus.textContent = "方案已应用，可试听执行后版本";
      renderMixPlanPanel();
      notifySuccess("已应用 AI 混音方案");
    } catch (error) {
      notifyError(`应用混音方案失败：${error.message}`);
      mixPlanState.wasApplied = false;
      renderMixPlanPanel();
    }
  });
  previewMixOriginalButton?.addEventListener("click", () => void previewMixVariant("original"));
  previewMixProposedButton?.addEventListener("click", () => void previewMixVariant("proposed"));
  previewMixAppliedButton?.addEventListener("click", () => void previewMixVariant("applied"));
  stopMixPreviewButton?.addEventListener("click", () => {
    engine.stopPreview();
    if (mixPlanPreviewStatus) mixPlanPreviewStatus.textContent = "已停止混音版本试听";
    renderMixPlanPanel();
  });
  clipBankButton.addEventListener("click", () => setClipBankOpen(!clipBankOpen));
  document.getElementById("btn-add-return").onclick = () => createReturnTrack(store);
  document.getElementById("btn-add-return-mixer").onclick = () => createReturnTrack(store);

  headersEl.addEventListener("click", async (e) => {
    const freezeButton = e.target.closest("[data-freeze-track]");
    const mute = e.target.getAttribute("data-mute");
    const solo = e.target.getAttribute("data-solo");
    const deleteTrackId = e.target.getAttribute("data-delete-track");
    const header = e.target.closest(".track-header");
    const removeId = e.target.closest("[data-track-remove-effect]")?.dataset.trackRemoveEffect;
    const openId = e.target.closest("[data-track-open-effect]")?.dataset.trackOpenEffect;
    if (removeId) {
      e.preventDefault();
      e.stopPropagation();
      const track = getEffectTrack(removeId);
      if (track) {
        if (nativeGuiEffectId === removeId) {
          await closeNativePluginGui().catch(() => {});
          stopNativeGuiSync();
        }
        removeEffect(store, track.id, removeId);
      }
      return;
    }
    if (openId) {
      e.preventDefault();
      e.stopPropagation();
      await openPluginEditor(openId);
      return;
    }
    if (freezeButton) {
      e.preventDefault();
      e.stopPropagation();
      void toggleTrackFreeze(freezeButton.getAttribute("data-freeze-track"));
      return;
    }
    if (mute) return toggleTrackMute(store, mute);
    if (solo) return toggleTrackSolo(store, solo);
    if (deleteTrackId) {
      try {
        window.dispatchEvent(new CustomEvent("chatdaw:midi-track-deleted", { detail: { trackId: deleteTrackId } }));
        deleteTrack(store, deleteTrackId);
      } catch (err) {
        notifyError(err.message);
      }
      return;
    }
    if (e.target.closest(".track-header-more, [data-vol], [data-pan-knob]")) return;
    if (header?.dataset.trackId) selectTrack(store, header.dataset.trackId);
  });

  // 单击只选择音轨；双击音轨头或空白轨道区域时主动展开下方细节。
  headersEl.addEventListener("dblclick", (e) => {
    if (e.target.closest("button, input, select, summary, .track-header-more, [data-track-open-effect], [data-track-remove-effect]")) return;
    const header = e.target.closest(".track-header");
    if (!header?.dataset.trackId) return;
    e.preventDefault();
    openInspectorForTrack(header.dataset.trackId);
  });

  tracksEl.addEventListener("dblclick", (e) => {
    if (e.target.closest(".clip, .automation-lane, button, input, select")) return;
    const lane = e.target.closest(".track-lane");
    if (!lane?.dataset.trackId) return;
    e.preventDefault();
    openInspectorForTrack(lane.dataset.trackId);
  });

  headersEl.addEventListener("change", (e) => {
    const volumeTrackId = e.target.getAttribute("data-vol");
    if (volumeTrackId) {
      setTrackVolume(store, volumeTrackId, e.target.value);
      return;
    }

    // Backward compatibility if an older DOM still contains a linear pan range.
    const legacyPanTrackId = e.target.getAttribute("data-pan");
    if (legacyPanTrackId) {
      setTrackPan(store, legacyPanTrackId, e.target.value);
      return;
    }

    const fx = e.target.getAttribute("data-fx");
    if (fx && e.target.value) {
      store.project.selectedTrackId = fx;
      store.project.selectedClipId = null;
      store.project.selectedClipIds = [];
      addPluginToTrack(store, { trackId: fx, pluginId: e.target.value });
      e.target.value = "";
      return;
    }
    const busTrackId = e.target.getAttribute("data-bus");
    if (busTrackId) {
      try {
        setTrackBus(store, busTrackId, e.target.value || null);
        notifySuccess(e.target.value ? "已路由到总线" : "已路由到主输出");
      } catch (err) {
        notifyError(`设置总线失败：${err.message}`);
      }
    }
  });

  effectRack.addEventListener("input", (e) => {
    const effectId = e.target.getAttribute("data-effect");
    const paramId = e.target.getAttribute("data-param");
    if (!effectId || !paramId) return;
    const track = getEffectTrack(effectId);
    if (!track) return;
    setPluginParam(store, {
      trackId: track.id,
      effectId,
      paramId,
      value: e.target.value,
    });
  });

  effectRack.addEventListener("click", async (e) => {
    const action = e.target.closest("button, select");
    const source = action || e.target;
    const openId = source.closest?.("[data-open-effect]")?.getAttribute("data-open-effect");
    if (openId) {
      openPluginEditor(openId);
      return;
    }
    const bypassId = source.getAttribute("data-bypass");
    const removeId = source.getAttribute("data-remove");
    const moveId = source.getAttribute("data-move-fx");
    const copySourceId = source.getAttribute("data-copy-chain");
    const hidePluginId = source.getAttribute("data-hide-plugin");
    const probePluginId = source.getAttribute("data-probe-plugin");
    const autoEffectId = source.getAttribute("data-auto-effect");
    const autoParamId = source.getAttribute("data-auto-param");
    const clearEffectId = source.getAttribute("data-clear-effect");
    const clearParamId = source.getAttribute("data-clear-param");
    if (
      !bypassId &&
      !removeId &&
      !moveId &&
      !copySourceId &&
      !hidePluginId &&
      !probePluginId &&
      !autoEffectId &&
      !clearEffectId
    ) return;
    const actionEffectId = bypassId || removeId || moveId || hidePluginId || probePluginId || autoEffectId || clearEffectId;
    const track = getEffectTrack(actionEffectId || "");
    if (!track && !copySourceId) return;
    if (copySourceId) {
      const targetId = effectRack.querySelector("[data-copy-target]")?.value;
      try {
        const result = copyTrackEffects(store, {
          sourceTrackId: copySourceId,
          targetTrackId: targetId,
          replace: true,
        });
        notifySuccess(`已复制 ${result.copied} 个插件到目标音轨`);
      } catch (err) {
        notifyError(err.message);
      }
      return;
    }
    if (probePluginId) {
      const fx = track.effects.find((item) => item.id === probePluginId);
      try {
        const probed = await probeEffectPlugin(normalizeEffectInstance(fx));
        Object.assign(fx, normalizeEffectInstance(fx), {
          name: probed.name || fx.name,
          audioReady: probed.audioReady ?? fx.audioReady,
          audioPorts: probed.audioPorts || fx.audioPorts,
          sidechainCapability: probed.sidechainCapability || fx.sidechainCapability,
          latencySamples: probed.latencySamples ?? fx.latencySamples,
          latencyKnown: probed.latencyKnown ?? fx.latencyKnown,
          params: {
            ...(normalizeEffectInstance(fx).params || {}),
            ...Object.fromEntries((probed.params || []).map((param) => [param.id, param.value])),
          },
        });
        store.emit();
        notifySuccess(`已探测 ${probed.name || fx.name}，读取 ${probed.params?.length || 0} 个参数`);
      } catch (err) {
        notifyError(`探测失败：${err.message}`);
      }
      return;
    }
    if (moveId) {
      try {
        const result = moveEffect(store, {
          trackId: track.id,
          effectId: moveId,
          direction: source.dataset.dir,
        });
        if (!result.moved) notifyInfo("插件已经在该方向的边界");
      } catch (err) {
        notifyError(`移动插件失败：${err.message}`);
      }
      return;
    }
    if (hidePluginId) {
      const fx = track.effects.find((item) => item.id === hidePluginId);
      try {
        await blacklistEffectPlugin(normalizeEffectInstance(fx), "user-hidden");
        removeEffect(store, track.id, hidePluginId);
        notifySuccess("已隐藏该本机插件，并从当前音轨移除");
      } catch (err) {
        notifyError(err.message);
      }
      return;
    }
    if (autoEffectId && autoParamId) {
      const fx = track.effects.find((item) => item.id === autoEffectId);
      const def = fx ? getEffectDefinition(normalizeEffectInstance(fx).pluginId) : null;
      const param = def?.params.find((item) => item.id === autoParamId);
      try {
        addAutomationPoint(store, {
          trackId: track.id,
          param: `plugin:${autoEffectId}:${autoParamId}`,
          beat: engine.getPlayheadBeat(),
          value: normalizeEffectInstance(fx).params?.[autoParamId] ?? param?.value ?? 0,
        });
        notifySuccess(`已写入${fx?.name || "插件"} / ${param?.label || autoParamId}自动化点`);
      } catch (err) {
        notifyError(err.message);
      }
      return;
    }
    if (clearEffectId && clearParamId) {
      const fx = track.effects.find((item) => item.id === clearEffectId);
      const def = fx ? getEffectDefinition(normalizeEffectInstance(fx).pluginId) : null;
      const param = def?.params.find((item) => item.id === clearParamId);
      try {
        const result = clearAutomation(store, {
          trackId: track.id,
          param: `plugin:${clearEffectId}:${clearParamId}`,
        });
        notifySuccess(`已清除 ${result.cleared} 个${fx?.name || "插件"} / ${param?.label || clearParamId}自动化点`);
      } catch (err) {
        notifyError(err.message);
      }
      return;
    }
    if (bypassId) {
      try {
        const result = togglePluginBypass(store, { trackId: track.id, effectId: bypassId });
        notifySuccess(result.bypass ? "已旁路插件" : "已启用插件");
      } catch (err) {
        notifyError(`切换旁路失败：${err.message}`);
      }
      return;
    }
    if (removeId) {
      try {
        removeEffect(store, track.id, removeId);
        notifySuccess("已删除插件");
      } catch (err) {
        notifyError(`删除插件失败：${err.message}`);
      }
    }
  });

  pluginEditorClose.addEventListener("click", closePluginEditor);
  pluginEditor.addEventListener("click", async (e) => {
    if (e.target === pluginEditor) {
      closePluginEditor();
      return;
    }
    const context = getPluginEditorContext();
    if (!context) return;
    const { track, effect: fx } = context;
    const action = e.target.closest("button, input");
    const source = action || e.target;
    const bypassId = source.getAttribute("data-editor-bypass");
    const removeId = source.getAttribute("data-editor-remove");
    const hideId = source.getAttribute("data-editor-hide");
    const nativeGuiId = source.getAttribute("data-editor-native-gui");
    const nativeGuiCloseId = source.getAttribute("data-editor-native-gui-close");
    const runtimeRefreshId = source.getAttribute("data-editor-runtime-refresh");
    const probeId = source.getAttribute("data-editor-probe");
    const autoId = source.getAttribute("data-editor-auto");
    const autoParamId = source.getAttribute("data-editor-auto-param");
    const clearId = source.getAttribute("data-editor-clear");
    const clearParamId = source.getAttribute("data-editor-clear-param");
    const realtimeStartId = source.getAttribute("data-editor-realtime-start");
    const realtimeStopId = source.getAttribute("data-editor-realtime-stop");
    const realtimeRefreshId = source.getAttribute("data-editor-realtime-refresh");
    const timelineRealtimeStartId = source.getAttribute("data-editor-timeline-realtime-start");
    const timelineRealtimeStopId = source.getAttribute("data-editor-timeline-realtime-stop");
    const safeResetId = source.getAttribute("data-editor-safe-reset");

    if (safeResetId) {
      if (engine.playing) engine.pause();
      setPluginParam(store, { trackId: track.id, effectId: safeResetId, paramId: "0", value: 80 });
      setPluginParam(store, { trackId: track.id, effectId: safeResetId, paramId: "1", value: 0 });
      renderPluginEditor();
      notifySuccess("AUHipass 已恢复为 80Hz / 0dB，请重新播放");
      return;
    }

    if (realtimeRefreshId) {
      await refreshNativeRealtimeRouting();
      return;
    }
    if (realtimeStartId) {
      try {
        await startNativeRealtimeRoute(fx);
        renderPluginEditor();
        notifySuccess(`已启动 ${fx.name || "AU 插件"} 实时路由`);
      } catch (err) {
        notifyError(`启动实时路由失败：${err.message}`);
        await refreshNativeRealtimeRouting();
      }
      return;
    }
    if (realtimeStopId) {
      try {
        await stopNativeRealtimeRoute();
        renderPluginEditor();
        notifySuccess("已停止 AU 实时路由");
      } catch (err) {
        notifyError(`停止实时路由失败：${err.message}`);
      }
      return;
    }
    if (timelineRealtimeStartId) {
      try {
        await startTimelineRealtimeRoute(fx);
        renderPluginEditor();
        notifySuccess(`已启用 ${fx.name || "原生插件"} 时间线实时处理`);
      } catch (err) {
        timelineRealtimeError = err.message;
        renderPluginEditor();
        notifyError(`启用时间线实时插件失败：${err.message}`);
      }
      return;
    }
    if (timelineRealtimeStopId) {
      try {
        await stopTimelineRealtimeRoute();
        renderPluginEditor();
        notifySuccess("已停用时间线实时插件");
      } catch (err) {
        timelineRealtimeError = err.message;
        renderPluginEditor();
        notifyError(`停用时间线实时插件失败：${err.message}`);
      }
      return;
    }

    if (runtimeRefreshId) {
      await refreshPluginRuntimeState(fx);
      return;
    }

    if (nativeGuiId) {
      try {
        await openNativePluginGui(fx);
        startNativeGuiSync(fx.id);
        renderPluginEditor();
        notifySuccess(`已打开 ${fx.name || "插件"} 原生界面`);
      } catch (err) {
        nativeGuiRuntime = { effectId: fx.id, state: "disconnected", error: err.message, lastSyncAt: 0 };
        renderPluginEditor();
        notifyError(`原生界面打开失败：${err.message}`);
      }
      return;
    }
    if (nativeGuiCloseId) {
      try {
        await closeNativePluginGui();
        stopNativeGuiSync();
        renderPluginEditor();
        notifySuccess("已关闭原生插件界面");
      } catch (err) {
        notifyError(`原生界面关闭失败：${err.message}`);
      }
      return;
    }

    if (bypassId) {
      togglePluginBypass(store, { trackId: track.id, effectId: bypassId });
      renderPluginEditor();
      return;
    }
    if (removeId) {
      try {
        removeEffect(store, track.id, removeId);
        closePluginEditor();
        notifySuccess("已删除插件");
      } catch (err) {
        notifyError(`删除插件失败：${err.message}`);
      }
      return;
    }
    if (hideId) {
      try {
        await blacklistEffectPlugin(fx, "user-hidden");
        removeEffect(store, track.id, hideId);
        closePluginEditor();
        notifySuccess("已隐藏该本机插件，并从当前音轨移除");
      } catch (err) {
        notifyError(err.message);
      }
      return;
    }
    if (probeId) {
      try {
        const probed = await probeEffectPlugin(fx);
        const stored = track.effects.find((item) => item.id === probeId);
        if (stored) {
          Object.assign(stored, normalizeEffectInstance(stored), {
            name: probed.name || stored.name,
            audioReady: probed.audioReady ?? stored.audioReady,
            audioPorts: probed.audioPorts || stored.audioPorts,
            sidechainCapability: probed.sidechainCapability || stored.sidechainCapability,
            latencySamples: probed.latencySamples ?? stored.latencySamples,
            latencyKnown: probed.latencyKnown ?? stored.latencyKnown,
            params: {
              ...(normalizeEffectInstance(stored).params || {}),
              ...Object.fromEntries((probed.params || []).map((param) => [param.id, param.value])),
            },
          });
          store.emit();
        }
        renderPluginEditor();
        notifySuccess(`已探测 ${probed.name || fx.name}，读取 ${probed.params?.length || 0} 个参数`);
      } catch (err) {
        notifyError(`探测失败：${err.message}`);
      }
      return;
    }
    if (autoId && autoParamId) {
      const capability = getPluginParameterCapability(fx, autoParamId);
      if (!capability.automatable) return notifyInfo(capability.reason);
      const def = getEffectDefinition(fx.pluginId);
      const param = def?.params.find((item) => item.id === autoParamId);
      addAutomationPoint(store, {
        trackId: track.id,
        param: `plugin:${fx.id}:${autoParamId}`,
        beat: engine.getPlayheadBeat(),
        value: fx.params?.[autoParamId] ?? param?.value ?? 0,
      });
      renderPluginEditor();
      notifySuccess(`已写入${fx.name || "插件"} / ${param?.label || autoParamId}自动化点`);
      return;
    }
    if (clearId && clearParamId) {
      const def = getEffectDefinition(fx.pluginId);
      const param = def?.params.find((item) => item.id === clearParamId);
      const result = clearAutomation(store, {
        trackId: track.id,
        param: `plugin:${fx.id}:${clearParamId}`,
      });
      renderPluginEditor();
      notifySuccess(`已清除 ${result.cleared} 个${fx.name || "插件"} / ${param?.label || clearParamId}自动化点`);
    }
  });

  pluginEditor.addEventListener("pointerdown", (event) => {
    if (event.target.matches?.("[data-editor-param]:not(:disabled)")) pluginEditorRangePointerId = event.pointerId;
  });
  function finishPluginRangePointer(event) {
    if (pluginEditorRangePointerId === null || (event.type !== "blur" && event.pointerId !== pluginEditorRangePointerId)) return;
    pluginEditorRangePointerId = null;
    if (pluginEditorRefreshPending && pluginEditorState && !isPluginValueEditing()) renderPluginEditor();
  }
  window.addEventListener("pointerup", finishPluginRangePointer);
  window.addEventListener("pointercancel", finishPluginRangePointer);
  window.addEventListener("blur", finishPluginRangePointer);

  pluginEditor.addEventListener("input", (e) => {
    if (e.target.matches("[data-editor-value-editor]")) return;
    const effectId = e.target.getAttribute("data-editor-param");
    const paramId = e.target.getAttribute("data-editor-param-id");
    if (!effectId || !paramId) return;
    const context = getPluginEditorContext();
    if (!context) return;
    const capability = getPluginParameterCapability(context.effect, paramId);
    if (!capability.writable) return notifyInfo(capability.reason);
    pluginEditorRangeWriting = true;
    try {
      setPluginParam(store, {
        trackId: context.track.id,
        effectId,
        paramId,
        value: e.target.value,
      });
    } finally {
      pluginEditorRangeWriting = false;
    }
    const def = getEffectDefinition(context.effect.pluginId);
    const param = def?.params.find((item) => item.id === paramId);
    const output = pluginEditor.querySelector(`[data-editor-output="${effectId}:${paramId}"]`);
    if (output && param) output.textContent = formatParamValue(param, e.target.value);
    queueNativeRealtimeParameter(effectId, paramId, e.target.value);
    queueTimelineRealtimeParameter(effectId, paramId, e.target.value);
    queueNativeGuiParameter(effectId, paramId, e.target.value);
  });

  pluginEditor.addEventListener("dblclick", (e) => {
    const output = e.target.closest?.("[data-editor-output]");
    if (output) beginPluginValueEdit(output);
  });

  pluginEditor.addEventListener("keydown", (e) => {
    const input = e.target.closest?.("[data-editor-value-editor]");
    if (!input) return;
    if (e.key === "Enter") {
      e.preventDefault();
      finishPluginValueEdit(input);
    } else if (e.key === "Escape") {
      e.preventDefault();
      finishPluginValueEdit(input, { cancel: true });
    }
  });

  pluginEditor.addEventListener("blur", (e) => {
    const input = e.target.closest?.("[data-editor-value-editor]");
    if (input) finishPluginValueEdit(input);
  }, true);

  pluginEditor.addEventListener("change", (e) => {
    if (e.target.matches("[data-editor-vst3-latency-mode]")) {
      const nextKey = String(e.target.value || "balanced");
      if (!VST3_REALTIME_PROFILES[nextKey]) return;
      vst3RealtimeProfileKey = nextKey;
      try { window.localStorage.setItem("chatdaw:vst3-realtime-profile", nextKey); } catch {}
      const context = getPluginEditorContext();
      if (context?.effect?.provider === "native:vst3" && timelineRealtimeOwnsEffect(context.effect.id)) {
        void startTimelineRealtimeRoute(context.effect)
          .then(() => {
            renderPluginEditor();
            notifySuccess(`VST3 已切换为${VST3_REALTIME_PROFILES[nextKey].label}模式`);
          })
          .catch((err) => {
            timelineRealtimeError = err.message;
            renderPluginEditor();
            notifyError(`切换 VST3 延迟模式失败：${err.message}`);
          });
      } else {
        renderPluginEditor();
        notifySuccess(`VST3 延迟模式：${VST3_REALTIME_PROFILES[nextKey].label}`);
      }
      return;
    }
    if (e.target.matches("[data-editor-realtime-input]")) {
      nativeRealtimeInputDeviceId = e.target.value;
      renderPluginEditor();
      return;
    }
    if (e.target.matches("[data-editor-realtime-output]")) {
      nativeRealtimeOutputDeviceId = e.target.value;
      renderPluginEditor();
    }
  });

  if (automationModeButton) {
    automationModeButton.addEventListener("click", () => {
      automationMode = !automationMode;
      automationSelectedPoint = null;
      automationDragState = null;
      void render();
    });
  }

  if (automationParamSelect) {
    automationParamSelect.addEventListener("change", () => {
      const track = selectedAutomationTrack();
      if (!track || !automationParamSelect.value) return;
      track.automationView = automationParamSelect.value;
      automationSelectedPoint = null;
      void render();
    });
  }

  if (automationClearButton) {
    automationClearButton.addEventListener("click", () => {
      const track = selectedAutomationTrack();
      const option = track ? currentAutomationOption(track) : null;
      if (!track || !option) return;
      if (!option.points.length) return notifyInfo("当前参数还没有自动化点");
      try {
        const result = clearAutomation(store, {
          trackId: track.id,
          param: option.key,
        });
        automationSelectedPoint = null;
        notifySuccess(`已清除 ${result.cleared} 个${option.label}自动化点`);
      } catch (err) {
        notifyError(err.message);
      }
    });
  }

  automationPanel.addEventListener("click", (e) => {
    const addParam = e.target.getAttribute("data-auto-add");
    const clearParam = e.target.getAttribute("data-auto-clear");
    if (!addParam && !clearParam) return;
    const sel = store.project.selectedClipId
      ? store.findClip(store.project.selectedClipId)
      : null;
    const track = sel?.track || store.project.tracks.find((t) => t.id === store.project.selectedTrackId);
    if (!track) return notifyInfo("请先选中音轨或片段");
    try {
      if (addParam) {
        const value = addParam === "pan" ? Number(track.pan) : Number(track.volume);
        addAutomationPoint(store, {
          trackId: track.id,
          param: addParam,
          beat: engine.getPlayheadBeat(),
          value,
        });
        notifySuccess(`已写入${addParam === "pan" ? "声像" : "音量"}自动化点`);
      }
      if (clearParam) {
        const result = clearAutomation(store, { trackId: track.id, param: clearParam });
        notifySuccess(`已清除 ${result.cleared} 个自动化点`);
      }
    } catch (err) {
      notifyError(err.message);
    }
  });


  midiTakePanel.addEventListener("change", (e) => {
    const filter = e.target.closest?.("[data-midi-panel-filter]");
    if (!filter) return;
    midiTakePanel.dataset.filter = filter.value;
    const track = store.project.tracks.find((item) => item.id === store.project.selectedTrackId);
    renderMidiTakePanel(track);
  });

  midiTakePanel.addEventListener("click", (e) => {
    const selectAll = e.target.closest("[data-midi-panel-select-all]");
    const clearSelection = e.target.closest("[data-midi-panel-clear-selection]");
    const hideSelected = e.target.closest("[data-midi-panel-hide]");
    const restoreSelected = e.target.closest("[data-midi-panel-restore]");
    const viewTake = e.target.closest("[data-midi-panel-select]");
    if (!selectAll && !clearSelection && !hideSelected && !restoreSelected && !viewTake) return;
    const track = store.project.tracks.find((item) => item.id === store.project.selectedTrackId);
    if (!track || track.kind !== "midi") return;
    try {
      if (viewTake) {
        track.selectedTakeId = viewTake.dataset.midiPanelSelect || null;
        store.emit();
        return;
      }
      const checks = [...midiTakePanel.querySelectorAll("[data-midi-panel-check]")];
      if (selectAll || clearSelection) {
        for (const check of checks) check.checked = Boolean(selectAll);
        return;
      }
      const takeIds = checks.filter((check) => check.checked).map((check) => check.value);
      if (!takeIds.length) {
        notifyInfo("请先选择至少一个 Take");
        return;
      }
      const hidden = Boolean(hideSelected);
      const result = setMidiTakesHidden(store, { trackId: track.id, takeIds, hidden });
      notifySuccess(`${hidden ? "已隐藏" : "已恢复"} ${result.changed} 个 Take`);
    } catch (err) {
      notifyError(err.message);
    }
  });

  bpmInput.addEventListener("change", () => setBpm(store, engine, bpmInput.value));
  gridInput.addEventListener("change", () => setGridDivision(store, gridInput.value));
  metronomeInput.addEventListener("change", () => {
    store.project.metronome = metronomeInput.checked;
    store.emit();
  });
  midiPunchInput.addEventListener("change", () => {
    store.project.midiRecording = {
      ...midiRecordingSettings(),
      punchEnabled: midiPunchInput.checked,
    };
    store.emit();
  });
  midiOverdubInput.addEventListener("change", () => {
    store.project.midiRecording = {
      ...midiRecordingSettings(),
      overdub: midiOverdubInput.checked,
    };
    store.emit();
  });
  const updateMidiPunchSettings = () => {
    const current = midiRecordingSettings();
    store.project.midiRecording = {
      ...current,
      punchStartBeat: Math.max(0, Number(midiPunchStartInput.value) || 0),
      punchEndBeat: Math.max(0.0625, Number(midiPunchEndInput.value) || 16),
      preRollBeats: Math.max(0, Math.min(16, Number(midiPreRollInput.value) || 0)),
    };
    store.emit();
  };
  midiPunchStartInput.addEventListener("change", updateMidiPunchSettings);
  midiPunchEndInput.addEventListener("change", updateMidiPunchSettings);
  midiPreRollInput.addEventListener("change", updateMidiPunchSettings);
  midiOutputSelect.addEventListener("focus", async () => {
    await ensureMidiAccess();
    updateMidiOutputOptions();
  });
  midiOutputSelect.addEventListener("change", () => {
    midiOutput.select(midiOutputSelect.value);
    const track = selectedMidiTrack();
    const output = midiOutput.selectedOutput();
    if (track?.instrumentConfig?.type === "external-midi") {
      setMidiExternalOutput(store, {
        trackId: track.id,
        outputId: midiOutput.outputId,
        outputName: output?.name || "",
      });
    }
    notifyInfo(midiOutput.selectedOutput() ? `MIDI 输出已选择：${midiOutput.selectedOutput().name || "外部设备"}` : "已关闭 MIDI 输出");
  });
  audioInputDeviceSelect?.addEventListener("focus", () => {
    void refreshAudioInputDevices({ requestPermission: true });
  });
  audioInputDeviceSelect?.addEventListener("change", () => {
    const device = audioInputDevices.find((item) => item.id === audioInputDeviceSelect.value);
    updateAudioInputSettings({
      deviceId: audioInputDeviceSelect.value,
      deviceLabel: device?.label || "默认输入",
      permission: audioInputDeviceSelect.value ? "granted" : "unknown",
    });
  });
  audioInputChannelsSelect?.addEventListener("change", () => {
    updateAudioInputSettings({ channelCount: Number(audioInputChannelsSelect.value) || 2 });
  });
  audioInputRefreshButton?.addEventListener("click", () => {
    void refreshAudioInputDevices({ requestPermission: true });
  });
  const updateMidiSyncSettings = () => {
    store.project.midiSync = normalizeMidiSync({
      ...midiSyncSettings(),
      clockEnabled: midiClockInput.checked,
      startDelayMs: Number(midiStartDelayInput.value) || 0,
      outputLatencyMs: Number(midiOutputLatencyInput.value) || 0,
    });
    store.emit();
  };
  midiClockInput.addEventListener("change", updateMidiSyncSettings);
  midiStartDelayInput.addEventListener("input", updateMidiSyncSettings);
  midiOutputLatencyInput.addEventListener("input", updateMidiSyncSettings);
  snapInput.addEventListener("change", () => {
    store.project.snap = snapInput.checked;
    store.emit();
  });
  const updateLoop = () => {
    setLoop(store, {
      enabled: loopInput.checked,
      startBeat: loopStartInput.value,
      endBeat: loopEndInput.value,
    });
  };
  loopInput.addEventListener("change", updateLoop);
  loopStartInput.addEventListener("input", updateLoop);
  loopEndInput.addEventListener("input", updateLoop);
  masterGain.addEventListener("input", () => {
    setMasterVolume(store, masterGain.value);
    engine.setMasterVolume(masterGain.value);
  });

  function inspectorPanTargetTrack() {
    const sel = store.project.selectedClipId
      ? store.findClip(store.project.selectedClipId)
      : null;
    return sel?.track
      || store.project.tracks.find((track) => track.id === store.project.selectedTrackId)
      || null;
  }

  // Hidden range kept for compatibility with the existing Inspector DOM/API.
  // If something updates it programmatically, commit on change rather than
  // every input tick to avoid re-rendering during a drag.
  inspPan.addEventListener("change", () => {
    const track = inspectorPanTargetTrack();
    if (track) setTrackPan(store, track.id, inspPan.value);
  });

  if (inspPanKnob) {
    inspPanKnob.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      event.stopPropagation();

      const track = inspectorPanTargetTrack();
      if (!track) return;

      const pointerId = event.pointerId;
      const startX = event.clientX;
      const startY = event.clientY;
      const startValue = clampTrackPanValue(inspPanKnob.dataset.panValue);
      let currentValue = startValue;

      inspPanKnob.classList.add("dragging");
      inspPanKnob.setPointerCapture?.(pointerId);

      const onMove = (moveEvent) => {
        if (moveEvent.pointerId !== pointerId) return;

        const dx = moveEvent.clientX - startX;
        const dy = startY - moveEvent.clientY;
        const delta = (dx + dy) / 92;
        currentValue = clampTrackPanValue(
          Math.round((startValue + delta) * 100) / 100,
        );

        inspPan.value = String(currentValue);
        updateTrackPanKnobVisual(inspPanKnob, currentValue);
        engine.setTrackPanRealtime?.(track.id, currentValue);
      };

      const finish = (endEvent) => {
        if (endEvent.pointerId !== pointerId) return;

        inspPanKnob.removeEventListener("pointermove", onMove);
        inspPanKnob.removeEventListener("pointerup", finish);
        inspPanKnob.removeEventListener("pointercancel", finish);
        inspPanKnob.classList.remove("dragging");
        try { inspPanKnob.releasePointerCapture?.(pointerId); } catch {}

        const activeTrack = inspectorPanTargetTrack();
        if (activeTrack) setTrackPan(store, activeTrack.id, currentValue);
      };

      inspPanKnob.addEventListener("pointermove", onMove);
      inspPanKnob.addEventListener("pointerup", finish);
      inspPanKnob.addEventListener("pointercancel", finish);
    });

    inspPanKnob.addEventListener("dblclick", (event) => {
      event.preventDefault();
      event.stopPropagation();

      const track = inspectorPanTargetTrack();
      if (!track) return;

      inspPan.value = "0";
      updateTrackPanKnobVisual(inspPanKnob, 0);
      setTrackPan(store, track.id, 0);
    });

    inspPanKnob.addEventListener("keydown", (event) => {
      let next = clampTrackPanValue(inspPanKnob.dataset.panValue);
      const step = event.shiftKey ? 0.01 : 0.05;

      if (event.key === "ArrowLeft" || event.key === "ArrowDown") next -= step;
      else if (event.key === "ArrowRight" || event.key === "ArrowUp") next += step;
      else if (event.key === "Home" || event.key === "0") next = 0;
      else return;

      event.preventDefault();
      event.stopPropagation();

      next = clampTrackPanValue(Math.round(next * 100) / 100);
      inspPan.value = String(next);
      updateTrackPanKnobVisual(inspPanKnob, next);
      const track = inspectorPanTargetTrack();
      if (track) engine.setTrackPanRealtime?.(track.id, next);
    });

    inspPanKnob.addEventListener("keyup", (event) => {
      if (!["ArrowLeft", "ArrowDown", "ArrowRight", "ArrowUp", "Home", "0"].includes(event.key)) return;

      const track = inspectorPanTargetTrack();
      if (!track) return;

      setTrackPan(
        store,
        track.id,
        clampTrackPanValue(inspPanKnob.dataset.panValue),
      );
    });
  }
  inspGain.addEventListener("input", () => {
    syncRangeVisual(inspGain, inspGainReadout, (value) => `${Math.round(value * 100)}%`);
    const track = inspectorPanTargetTrack();
    if (track) {
      engine.setTrackVolumeRealtime?.(track.id, inspGain.value);
      setTrackVolume(store, track.id, inspGain.value);
    }
  });
  inspSendReverb.addEventListener("input", () => {
    syncRangeVisual(inspSendReverb, inspSendReverbReadout, (value) => `${Math.round(value * 100)}%`);
    const track = store.project.selectedClipId
      ? store.findClip(store.project.selectedClipId)?.track
      : store.project.tracks.find((t) => t.id === store.project.selectedTrackId);
    if (track) setTrackSendReverb(store, track.id, inspSendReverb.value);
  });
  inspFadeIn.addEventListener("input", () => {
    syncRangeVisual(inspFadeIn, inspFadeInReadout, (value) => `${value.toFixed(2)}s`);
    const clipId = store.project.selectedClipId;
    if (!clipId) return;
    try {
      setClipFades(store, { clipId, fadeInSec: Number(inspFadeIn.value) });
    } catch (err) {
      notifyError(`设置淡入失败：${err.message}`);
    }
  });
  inspFadeOut.addEventListener("input", () => {
    syncRangeVisual(inspFadeOut, inspFadeOutReadout, (value) => `${value.toFixed(2)}s`);
    const clipId = store.project.selectedClipId;
    if (!clipId) return;
    try {
      setClipFades(store, { clipId, fadeOutSec: Number(inspFadeOut.value) });
    } catch (err) {
      notifyError(`设置淡出失败：${err.message}`);
    }
  });
  stretchApplyButton.addEventListener("click", () => {
    const clipId = store.project.selectedClipId;
    if (!clipId) return notifyInfo("请先选中音频片段");
    try {
      const result = stretchClip(store, { clipId, durationSec: Number(inspStretchDuration.value) });
      notifySuccess(`片段已拉伸为 ${result.durationSec.toFixed(2)} 秒（${result.playbackRate.toFixed(3)}×）`);
    } catch (err) {
      notifyError(`时间伸缩失败：${err.message}`);
    }
  });
  detectTransientsButton.addEventListener("click", () => {
    const clipId = store.project.selectedClipId;
    if (!clipId) return notifyInfo("请先选中音频片段");
    void analyzeClipTransients(store, engine, { clipId }).then((result) => {
      notifySuccess(`已检测 ${result.count} 个瞬态`);
    }).catch((err) => notifyError(`瞬态检测失败：${err.message}`));
  });
  alignTransientsButton.addEventListener("click", () => {
    const targetClipId = store.project.selectedClipId;
    const referenceClipId = (store.project.selectedClipIds || []).find((id) => id !== targetClipId);
    if (!targetClipId || !referenceClipId) return notifyInfo("请按 Cmd/Ctrl 选中两个片段，再确定当前片段为需要移动的目标");
    void alignClipTransients(store, engine, {
      clipId: targetClipId,
      referenceClipId,
    }).then(() => {
      notifySuccess("已按首瞬态对齐片段");
    }).catch((err) => notifyError(`瞬态对齐失败：${err.message}`));
  });

  const addFx = (type) => {
    const sel = store.project.selectedClipId
      ? store.findClip(store.project.selectedClipId)
      : null;
    const track = sel?.track || store.project.tracks.find((item) => item.id === store.project.selectedTrackId);
    if (!track) return notifyInfo("请先选中音轨或片段");
    addEffect(store, track.id, type);
  };
  document.getElementById("insp-add-eq").onclick = () => addFx("eq");
  document.getElementById("insp-add-delay").onclick = () => addFx("delay");
  document.getElementById("insp-add-reverb").onclick = () => addFx("reverb");

  document.getElementById("btn-play").onclick = () => {
    const result = engine.toggle();
    result?.catch?.((err) => notifyError(`播放失败：${err.message}`));
  };
  document.getElementById("btn-stop").onclick = () => engine.stop();
  midiRecordButton.onclick = () => void toggleMidiRecording();
  midiCaptureButton.onclick = () => void toggleExternalAudioCapture();
  audioRecordButton?.addEventListener("click", () => void toggleAudioRecording());
  audioMonitorButton?.addEventListener("click", () => void toggleAudioMonitor());
  midiCalibrationButton.onclick = () => void calibrateExternalMidiLatency();
  document.getElementById("btn-add-track").onclick = () => createTrack(store);
  document.getElementById("btn-add-midi-track").onclick = () => createMidiTrack(store);
  initHummingInput(store, engine);
  document.getElementById("btn-accompaniment")?.addEventListener("click", () => accompaniment.open());
  document.getElementById("btn-add-bus").onclick = () => createBusTrack(store);
  document.getElementById("btn-undo").onclick = () => store.undo();
  document.getElementById("btn-redo").onclick = () => store.redo();
  document.getElementById("btn-zoom-out").onclick = () => zoomHorizontal(-1);
  document.getElementById("btn-fit-timeline")?.addEventListener("click", () => fitTimelineToView());
  document.getElementById("btn-zoom-in").onclick = () => zoomHorizontal(1);
  pointerToolButton.onclick = () => setTimelineTool("pointer");
  rangeToolButton.onclick = () => setTimelineTool("range");
  rippleButton?.addEventListener("click", () => setRippleMode(!rippleMode));
  setTimelineTool("pointer");
  setRippleMode(false);
  trackZoomOutButton.onclick = () => zoomVertical(-1);
  trackZoomInButton.onclick = () => zoomVertical(1);
  document.getElementById("btn-clear-time-selection").onclick = () => clearTimeSelection(store);
  document.getElementById("btn-delete-time-selection").onclick = () => {
    const selection = store.project.timeSelection;
    if (!selection?.enabled) return notifyInfo("请先在标尺或音轨空白处拖出时间选区");
    deleteTimeSelection(store, engine, selection);
  };
  document.getElementById("btn-loop-time-selection").onclick = () => {
    const selection = store.project.timeSelection;
    if (!selection?.enabled) return notifyInfo("请先在标尺或音轨空白处拖出时间选区");
    setLoop(store, selection);
  };
  document.getElementById("btn-duplicate-clip").onclick = () => {
    try {
      duplicateSelectedClip(store, engine);
    } catch (err) {
      notifyError(err.message);
    }
  };

  document.getElementById("btn-loop-clip").onclick = () => {
    try {
      const result = repeatClip(store, engine, { clipId: store.project.selectedClipId, count: 2 });
      notifySuccess(`已循环片段 ${result.count} 次`);
    } catch (err) {
      notifyError(`循环片段失败：${err.message}`);
    }
  };

  document.getElementById("btn-crossfade").onclick = () => {
    const ids = store.project.selectedClipIds || [];
    if (ids.length !== 2) return notifyInfo("请按 Cmd/Ctrl 选中同一音轨上的两个片段");
    try {
      const result = crossfadeClips(store, engine, {
        leftClipId: ids[0],
        rightClipId: ids[1],
        durationSec: 0.25,
      });
      notifySuccess(`已创建 ${result.durationSec.toFixed(2)} 秒交叉淡化`);
    } catch (err) {
      notifyError(`交叉淡化失败：${err.message}`);
    }
  };

  document.getElementById("btn-split").onclick = () => {
    const id = store.project.selectedClipId;
    if (!id) return notifyInfo("请先选中片段");
    try {
      splitClip(store, engine, { clipId: id, atBeat: engine.getPlayheadBeat() });
    } catch (err) {
      notifyError(err.message);
    }
  };

  document.getElementById("btn-trim-start").onclick = () => {
    const id = store.project.selectedClipId;
    if (!id) return notifyInfo("请先选中片段");
    const found = store.findClip(id);
    if (!found) return;
    const at = engine.getPlayheadBeat();
    if (at <= found.clip.startBeat) return;
    const delta = engine.beatsToSec(at - found.clip.startBeat);
    const sourceDelta = delta * clipPlaybackRate(found.clip);
    trimClip(store, {
      clipId: id,
      offsetSec: found.clip.offsetSec + sourceDelta,
      durationSec: found.clip.durationSec - delta,
      sourceDurationSec: clipSourceDurationSec(found.clip) - sourceDelta,
    });
    found.clip.startBeat = snapBeat(store, at);
    store.emit();
  };

  document.getElementById("btn-delete-clip").onclick = () => {
    const ids = store.project.selectedClipIds || [];
    if (ids.length) return deleteSelectedClips(store);
    const id = store.project.selectedClipId;
    if (id) deleteClip(store, id);
  };

  exportCancelButton?.addEventListener("click", () => {
    if (!exportController) return;
    exportCancelButton.disabled = true;
    exportCancelButton.textContent = "正在取消…";
    exportController.abort();
  });

  document.getElementById("btn-render-clip").onclick = async () => {
    const clipId = store.project.selectedClipId;
    if (!clipId) return notifyInfo("请先选中片段");
    updateClipPreviewUi({ state: "rendering", mode: "processed", message: "正在渲染处理后版本…" });
    try {
      const result = await renderClipWithPlugins(store, engine, {
        clipId,
      });
      updateClipPreviewUi({ state: "idle", mode: "processed", message: `已生成素材：${result.name}` });
      notifySuccess(`已渲染到素材区：${result.name}`);
    } catch (err) {
      updateClipPreviewUi({ state: "error", mode: "processed", message: `渲染失败：${err.message}` });
      notifyError("渲染失败：" + err.message);
    }
  };

  previewOriginalButton?.addEventListener("click", async () => {
    try {
      await engine.previewClip(store.project.selectedClipId, { processed: false });
    } catch (err) {
      notifyError(`原音预览失败：${err.message}`);
    }
  });
  previewProcessedButton?.addEventListener("click", async () => {
    try {
      await engine.previewClip(store.project.selectedClipId, { processed: true });
    } catch (err) {
      notifyError(`处理后预览失败：${err.message}`);
    }
  });
  previewStopButton?.addEventListener("click", () => engine.stopPreview());

  exportButton.onclick = async () => {
    if (exportingProject) return;
    exportingProject = true;
    exportController = new AbortController();
    exportButton.disabled = true;
    if (exportStemButton) exportStemButton.disabled = true;
    if (exportAllStemsButton) exportAllStemsButton.disabled = true;
    if (exportCancelButton) {
      exportCancelButton.hidden = false;
      exportCancelButton.disabled = false;
      exportCancelButton.textContent = "取消导出";
    }
    const originalLabel = exportButton.textContent;
    exportButton.textContent = "准备导出…";
    try {
      const readiness = validateExportReadiness(store, { allowNative: true });
      if (!readiness.ok) {
        logDiagnostic("wav_export", "error");
        notifyError(readiness.issues.find((issue) => issue.level === "error").message);
        return;
      }
      const plan = readiness.nativePlan || buildNativeExportPlan(store);
      if (plan.requiresNative) {
        const scopes = [
          plan.clipTracks.length ? `${plan.clipTracks.length} 条音轨` : "",
          plan.busTracks.length ? `${plan.busTracks.length} 条 Bus` : "",
          plan.returnTracks.length ? `${plan.returnTracks.length} 个 Return` : "",
        ].filter(Boolean).join("、");
        notifyInfo(`正在分阶段渲染本机插件：${scopes} · ${plan.formats.join(" / ")}`, 4200);
      }
      const warning = readiness.issues.find((issue) => issue.level === "warning");
      if (warning) notifyInfo(warning.message, 5200);
      exportButton.textContent = plan.requiresNative ? "渲染中…" : "导出中…";
      const blob = await exportProjectWav(store, engine, {
        range: store.project.timeSelection,
        targetLufs: stemTargetLufsSelect?.value ? Number(stemTargetLufsSelect.value) : null,
        signal: exportController.signal,
        onProgress: ({ progress, phase, detail }) => {
          if (!exportingProject) return;
          const percent = Math.round(progress * 100);
          exportButton.textContent = phase === "native" ? `本机处理 ${percent}%` : `导出 ${percent}%`;
          exportButton.title = detail || "正在导出工程";
        },
      });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = store.project.timeSelection?.enabled ? "chatdaw-selection.wav" : "chatdaw-export.wav";
      a.click();
      notifySuccess(store.project.timeSelection?.enabled ? "时间选区 WAV 已开始下载" : "全曲 WAV 已开始下载");
      logDiagnostic("wav_export", "ok");
    } catch (err) {
      logDiagnostic("wav_export", err?.name === "AbortError" ? "cancelled" : "error");
      if (err?.name === "AbortError") notifyInfo("已取消导出");
      else notifyError("导出失败：" + err.message);
    } finally {
      exportingProject = false;
      exportController = null;
      exportButton.disabled = false;
      exportButton.textContent = originalLabel;
      exportButton.title = "导出工程音频";
      if (exportStemButton) exportStemButton.disabled = false;
      if (exportAllStemsButton) exportAllStemsButton.disabled = false;
      if (exportCancelButton) {
        exportCancelButton.hidden = true;
        exportCancelButton.disabled = false;
        exportCancelButton.textContent = "取消导出";
      }
      updateContextToolbar();
    }
  };

  exportStemButton?.addEventListener("click", async () => {
    if (exportingProject) return;
    const track = store.project.tracks.find((item) => item.id === store.project.selectedTrackId);
    if (!track || track.kind === "bus") {
      updateContextToolbar();
      return notifyInfo("请选择音频或 MIDI 音轨后导出分轨");
    }
    exportingProject = true;
    exportController = new AbortController();
    const originalLabel = exportStemButton.textContent;
    exportButton.disabled = true;
    exportStemButton.disabled = true;
    if (exportAllStemsButton) exportAllStemsButton.disabled = true;
    exportStemButton.textContent = "准备分轨…";
    if (exportCancelButton) {
      exportCancelButton.hidden = false;
      exportCancelButton.disabled = false;
      exportCancelButton.textContent = "取消导出";
    }
    try {
      const result = await exportTrackStemWav(store, engine, {
        trackId: track.id,
        targetLufs: stemTargetLufsSelect?.value ? Number(stemTargetLufsSelect.value) : null,
        signal: exportController.signal,
        onProgress: ({ progress, phase, detail }) => {
          if (!exportingProject) return;
          const percent = Math.round(progress * 100);
          exportStemButton.textContent = phase === "native" ? `本机分轨 ${percent}%` : `分轨 ${percent}%`;
          exportStemButton.title = detail || "正在导出分轨";
        },
      });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(result.blob);
      a.download = result.name;
      a.click();
      const analysis = result.analysis || {};
      const lufs = Number(analysis.lufsIntegrated);
      const truePeak = Number(analysis.truePeakDb);
      const loudness = Number.isFinite(lufs) && Number.isFinite(truePeak)
        ? ` · LUFS ${lufs.toFixed(1)} · True Peak ${truePeak.toFixed(1)} dBTP`
        : "";
      notifySuccess(`已开始下载分轨：${result.name}${loudness}`);
    } catch (err) {
      if (err?.name === "AbortError") notifyInfo("已取消分轨导出");
      else notifyError("分轨导出失败：" + err.message);
    } finally {
      exportingProject = false;
      exportController = null;
      exportButton.disabled = false;
      exportStemButton.disabled = false;
      if (exportAllStemsButton) exportAllStemsButton.disabled = false;
      exportStemButton.textContent = originalLabel;
      exportStemButton.title = "导出当前选中音频或 MIDI 音轨的分轨";
      if (exportCancelButton) {
        exportCancelButton.hidden = true;
        exportCancelButton.disabled = false;
        exportCancelButton.textContent = "取消导出";
      }
      updateContextToolbar();
    }
  });

  exportAllStemsButton?.addEventListener("click", async () => {
    if (exportingProject) return;
    const tracks = (store.project.tracks || []).filter((track) => track.kind !== "bus");
    if (!tracks.length) return notifyInfo("当前工程没有可导出的音频或 MIDI 音轨");
    exportingProject = true;
    exportController = new AbortController();
    const originalLabel = exportAllStemsButton.textContent;
    exportButton.disabled = true;
    if (exportStemButton) exportStemButton.disabled = true;
    exportAllStemsButton.disabled = true;
    exportAllStemsButton.textContent = "准备全部分轨…";
    if (exportCancelButton) {
      exportCancelButton.hidden = false;
      exportCancelButton.disabled = false;
      exportCancelButton.textContent = "取消导出";
    }
    try {
      const result = await exportTrackStemsWav(store, engine, {
        trackIds: tracks.map((track) => track.id),
        targetLufs: stemTargetLufsSelect?.value ? Number(stemTargetLufsSelect.value) : null,
        signal: exportController.signal,
        onProgress: ({ progress, phase, detail, index, total }) => {
          if (!exportingProject) return;
          const percent = Math.round(progress * 100);
          exportAllStemsButton.textContent = phase === "native"
            ? `本机分轨 ${index + 1}/${total} · ${percent}%`
            : `分轨 ${index + 1}/${total} · ${percent}%`;
          exportAllStemsButton.title = detail || "正在导出全部分轨";
        },
      });
      for (const stem of result.results) {
        const url = URL.createObjectURL(stem.blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = stem.name;
        a.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      const target = Number.isFinite(Number(result.targetLufs)) ? `，目标 ${Number(result.targetLufs).toFixed(1)} LUFS` : "";
      notifySuccess(`已开始下载 ${result.results.length} 个分轨${target}`);
    } catch (err) {
      if (err?.name === "AbortError") notifyInfo("已取消全部分轨导出");
      else notifyError("全部分轨导出失败：" + err.message);
    } finally {
      exportingProject = false;
      exportController = null;
      exportButton.disabled = false;
      if (exportStemButton) exportStemButton.disabled = false;
      exportAllStemsButton.disabled = false;
      exportAllStemsButton.textContent = originalLabel;
      exportAllStemsButton.title = "导出全部音频和 MIDI 音轨分轨";
      if (exportCancelButton) {
        exportCancelButton.hidden = true;
        exportCancelButton.disabled = false;
        exportCancelButton.textContent = "取消导出";
      }
      updateContextToolbar();
    }
  });

  exportQueueButton?.addEventListener("click", async () => {
    if (exportingProject) return;
    const tracks = (store.project.tracks || []).filter((track) => track.kind !== "bus");
    if (!tracks.length) return notifyInfo("当前工程没有可加入导出队列的音轨");
    exportingProject = true;
    exportController = new AbortController();
    const originalLabel = exportQueueButton.textContent;
    exportButton.disabled = true;
    if (exportStemButton) exportStemButton.disabled = true;
    if (exportAllStemsButton) exportAllStemsButton.disabled = true;
    exportQueueButton.disabled = true;
    if (exportCancelButton) {
      exportCancelButton.hidden = false;
      exportCancelButton.disabled = false;
      exportCancelButton.textContent = "取消队列";
    }
    try {
      const tasks = buildExportQueue(store, { includeMaster: true, trackIds: tracks.map((track) => track.id) });
      const result = await runExportQueue(store, engine, {
        tasks,
        range: store.project.timeSelection,
        targetLufs: stemTargetLufsSelect?.value ? Number(stemTargetLufsSelect.value) : null,
        signal: exportController.signal,
        onProgress: ({ progress, task, attempt, phase }) => {
          if (!exportingProject) return;
          exportQueueButton.textContent = phase === "native"
            ? `本机处理 ${Math.round(progress * 100)}%`
            : `队列 ${Math.round(progress * 100)}%`;
          exportQueueButton.title = `${task?.name || "导出任务"} · 第 ${Number(attempt || 1)} 次`;
        },
      });
      for (const item of result.results) {
        const url = URL.createObjectURL(item.blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = item.name;
        a.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      const reportBlob = new Blob([JSON.stringify(result.report, null, 2)], { type: "application/json" });
      const reportUrl = URL.createObjectURL(reportBlob);
      const reportLink = document.createElement("a");
      reportLink.href = reportUrl;
      reportLink.download = "chatdaw-export-report.json";
      reportLink.click();
      window.setTimeout(() => URL.revokeObjectURL(reportUrl), 1000);
      notifySuccess(`导出队列完成：${result.results.length} 项音频与 1 份报告`);
    } catch (err) {
      if (err?.name === "AbortError") notifyInfo("已取消导出队列");
      else notifyError("导出队列失败：" + err.message);
    } finally {
      exportingProject = false;
      exportController = null;
      exportButton.disabled = false;
      if (exportStemButton) exportStemButton.disabled = false;
      if (exportAllStemsButton) exportAllStemsButton.disabled = false;
      exportQueueButton.disabled = false;
      exportQueueButton.textContent = originalLabel;
      exportQueueButton.title = "按队列导出主混音与全部分轨，并下载 JSON 报告";
      if (exportCancelButton) {
        exportCancelButton.hidden = true;
        exportCancelButton.disabled = false;
        exportCancelButton.textContent = "取消导出";
      }
      updateContextToolbar();
    }
  });

  let inspectorResizeState = null;

  function inspectorHeightBounds() {
    const panelHeight = dawPanel?.getBoundingClientRect().height || window.innerHeight;
    const min = dawPanel?.classList.contains("midi-inspector-open") ? 320 : 96;
    const max = Math.max(min, Math.min(window.innerHeight * 0.78, panelHeight - 150));
    return { min, max };
  }

  function setInspectorHeight(height, { persist = true } = {}) {
    if (!inspector) return;
    const { min, max } = inspectorHeightBounds();
    const next = Math.round(Math.max(min, Math.min(max, Number(height) || min)));
    inspector.style.height = `${next}px`;
    if (persist) {
      const key = dawPanel?.classList.contains("midi-inspector-open") ? "chatdaw.midiInspectorHeight" : "chatdaw.inspectorHeight";
      try { localStorage.setItem(key, String(next)); } catch {}
    }
  }

  if (inspector && inspectorResizer) {
    try {
      const savedHeight = Number(localStorage.getItem("chatdaw.inspectorHeight"));
      if (Number.isFinite(savedHeight) && savedHeight > 0) setInspectorHeight(savedHeight, { persist: false });
    } catch {}

    inspectorResizer.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      // 小按钮只做展开/收起；收起状态也不允许启动 resize。
      if (event.target.closest("#btn-inspector-collapse") || !workspacePanels.inspector) return;
      inspectorResizeState = {
        startY: event.clientY,
        startHeight: inspector.getBoundingClientRect().height,
      };
      inspectorResizer.classList.add("dragging");
      inspectorResizer.setPointerCapture?.(event.pointerId);
      event.preventDefault();
    });

    window.addEventListener("pointermove", (event) => {
      if (!inspectorResizeState) return;
      setInspectorHeight(inspectorResizeState.startHeight + (inspectorResizeState.startY - event.clientY), { persist: false });
      event.preventDefault();
    });

    window.addEventListener("pointerup", () => {
      if (!inspectorResizeState) return;
      inspectorResizeState = null;
      inspectorResizer.classList.remove("dragging");
      const current = inspector.getBoundingClientRect().height;
      setInspectorHeight(current, { persist: true });
    });

    inspectorResizer.addEventListener("dblclick", (event) => {
      if (!workspacePanels.inspector || event.target.closest("#btn-inspector-collapse")) return;
      inspector.style.removeProperty("height");
      const key = dawPanel?.classList.contains("midi-inspector-open") ? "chatdaw.midiInspectorHeight" : "chatdaw.inspectorHeight";
      try { localStorage.removeItem(key); } catch {}
    });
  }

  window.addEventListener("resize", () => {
    if (inspector?.style.height) setInspectorHeight(inspector.getBoundingClientRect().height, { persist: false });
    renderInspector();
  });

  setClipBankOpen(false);
  setMixPlanOpen(false);

  store.subscribe(() => {
    const nativeGuiStillExists = nativeGuiEffectId.startsWith("instrument:")
      ? store.project.tracks.some((track) => track.id === nativeGuiEffectId.slice("instrument:".length) && track.kind === "midi")
      : Boolean(getEffectTrack(nativeGuiEffectId)?.effects?.some((effect) => effect.id === nativeGuiEffectId));
    if (nativeGuiEffectId && !nativeGuiStillExists) {
      void closeNativePluginGui().catch(() => {});
      stopNativeGuiSync({ state: "closed", error: "效果器已从工程移除" });
    }
    syncNativeGuiFromProject();
    render();
    if (pluginEditorState && !pluginEditorRangeWriting && !isPluginValueEditing()) renderPluginEditor();
    if (mixPlanState.plan && mixPlanState.revision !== store.getRevision()) {
      mixPlanState.proposed = null;
      mixPlanState.difference = null;
      if (mixPlanState.wasApplied) {
        mixPlanState.wasApplied = false;
        mixPlanState.applied = null;
        if (mixPlanPreviewStatus) mixPlanPreviewStatus.textContent = "工程已变化，执行后版本已失效";
      } else if (mixPlanPreviewStatus) {
        mixPlanPreviewStatus.textContent = "工程已变化，请重新生成方案";
      }
    }
    renderMixPlanPanel();
    scheduleRealtimeAURouteReconcile();
  });
  render();
}

function updateMeters({ master, tracks, returns }) {
  for (const [trackId, meter] of Object.entries(tracks || {})) {
    const container = Array.from(document.querySelectorAll("[data-track-meter]"))
      .find((node) => node.dataset.trackMeter === trackId);
    const el = container?.querySelector(".meter-fill");
    if (el) el.style.transform = `scaleX(${meterToWidth(meter.peak)})`;
    const mixerEl = document.querySelector(`[data-mixer-meter="${trackId}"] .mixer-meter-fill`);
    if (mixerEl) mixerEl.style.transform = `scaleY(${meterToWidth(meter.peak)})`;
  }
  for (const [returnId, meter] of Object.entries(returns || {})) {
    const el = document.querySelector(`[data-mixer-return-meter="${returnId}"] .mixer-meter-fill`);
    if (el) el.style.transform = `scaleY(${meterToWidth(meter.peak)})`;
  }
  const masterLevel = meterToWidth(master?.peak || 0);
  const rmsLevel = meterToWidth(master?.rms || 0);
  const masterPeak = document.getElementById("master-peak");
  const masterRms = document.getElementById("master-rms");
  if (masterPeak) masterPeak.style.transform = `scaleX(${masterLevel})`;
  if (masterRms) masterRms.style.transform = `scaleX(${rmsLevel})`;
  const mixerMaster = document.querySelector("[data-mixer-master-meter] .mixer-meter-fill");
  if (mixerMaster) mixerMaster.style.transform = `scaleY(${masterLevel})`;
  updateMasterAnalysis(master?.analysis || master);
}

function updateMasterAnalysis(analysis = {}) {
  const lufsMomentary = Number.isFinite(Number(analysis.lufsMomentary)) ? Number(analysis.lufsMomentary) : Number(analysis.lufsApprox);
  const lufsShortTerm = Number.isFinite(Number(analysis.lufsShortTerm)) ? Number(analysis.lufsShortTerm) : lufsMomentary;
  const lufsIntegrated = Number.isFinite(Number(analysis.lufsIntegrated)) ? Number(analysis.lufsIntegrated) : lufsShortTerm;
  const truePeak = Number.isFinite(Number(analysis.truePeakDb)) ? Number(analysis.truePeakDb) : -100;
  const peak = Number.isFinite(Number(analysis.peakDb)) ? Number(analysis.peakDb) : -100;
  const peakHold = Number.isFinite(Number(analysis.peakHoldDb)) ? Number(analysis.peakHoldDb) : peak;
  const correlation = Number.isFinite(Number(analysis.correlation)) ? Number(analysis.correlation) : 0;
  const lufsMomentaryEl = document.getElementById("master-lufs-m");
  const lufsShortTermEl = document.getElementById("master-lufs-s");
  const lufsIntegratedEl = document.getElementById("master-lufs-i");
  const truePeakEl = document.getElementById("master-true-peak");
  const peakEl = document.getElementById("master-analysis-peak");
  const peakHoldEl = document.getElementById("master-peak-hold");
  const correlationEl = document.getElementById("master-correlation");
  const stateEl = document.getElementById("master-analysis-state");
  if (lufsMomentaryEl) lufsMomentaryEl.textContent = (Number.isFinite(lufsMomentary) ? lufsMomentary : -100).toFixed(1);
  if (lufsShortTermEl) lufsShortTermEl.textContent = (Number.isFinite(lufsShortTerm) ? lufsShortTerm : -100).toFixed(1);
  if (lufsIntegratedEl) lufsIntegratedEl.textContent = (Number.isFinite(lufsIntegrated) ? lufsIntegrated : -100).toFixed(1);
  if (truePeakEl) truePeakEl.textContent = `${truePeak.toFixed(1)} dB`;
  if (peakEl) peakEl.textContent = `${peak.toFixed(1)} dB`;
  if (peakHoldEl) peakHoldEl.textContent = `${peakHold.toFixed(1)} dB`;
  if (correlationEl) correlationEl.textContent = correlation.toFixed(2);
  if (stateEl) stateEl.textContent = Number(analysis.rms) > 0 ? "实时分析" : "等待播放";
  drawMasterSpectrum(document.getElementById("master-spectrum"), analysis.spectrum || []);
}

function drawMasterSpectrum(canvas, spectrum) {
  if (!canvas || !canvas.isConnected) return;
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(1, Math.round(rect.width));
  const height = Math.max(1, Math.round(rect.height));
  const ratio = window.devicePixelRatio || 1;
  if (canvas.width !== width * ratio || canvas.height !== height * ratio) {
    canvas.width = width * ratio;
    canvas.height = height * ratio;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.strokeStyle = "rgba(255,255,255,0.08)";
  ctx.lineWidth = 1;
  for (const fraction of [0.25, 0.5, 0.75]) {
    const y = Math.round(height * fraction) + 0.5;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }
  if (!spectrum.length) return;
  const gradient = ctx.createLinearGradient(0, 0, width, 0);
  gradient.addColorStop(0, "#2ea8ff");
  gradient.addColorStop(0.68, "#52d273");
  gradient.addColorStop(1, "#ffd166");
  ctx.strokeStyle = gradient;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  spectrum.forEach((value, index) => {
    const x = (index / Math.max(1, spectrum.length - 1)) * width;
    const y = height - Math.max(0, Math.min(1, Number(value) || 0)) * height;
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
}

function meterToWidth(value) {
  return Math.max(0, Math.min(1, Number(value) || 0));
}

function shortName(s) {
  const t = String(s || "");
  return t.length > 28 ? t.slice(0, 26) + "…" : t;
}

/** 将本机分析出的和弦按当前剪辑的裁切/拉伸状态投影到时间线，不参与指针事件。 */
function renderClipAnalysisChordMarkers(analysis, clip) {
  const chords = Array.isArray(analysis?.chords) ? analysis.chords : [];
  if (!chords.length || !clip) return "";
  const sourceStart = Math.max(0, Number(clip.offsetSec) || 0);
  const sourceEnd = sourceStart + Math.max(0.01, clipSourceDurationSec(clip));
  const timelineDuration = Math.max(0.01, Number(clip.durationSec) || 0.01);
  const rate = Math.max(0.01, clipPlaybackRate(clip));
  const parts = chords
    .filter((chord) => chord?.symbol && chord.symbol !== "N.C.")
    .map((chord) => {
      const startSec = Math.max(sourceStart, Number(chord.startSec) || 0);
      const endSec = Math.min(sourceEnd, Number(chord.endSec) || 0);
      if (endSec - startSec < 0.005) return "";
      const left = Math.max(0, Math.min(100, ((startSec - sourceStart) / rate) / timelineDuration * 100));
      const width = Math.max(0.25, Math.min(100 - left, ((endSec - startSec) / rate) / timelineDuration * 100));
      return `<span class="clip-analysis-chord" style="left:${left}%;width:${width}%">${escapeHtml(chord.symbol)}</span>`;
    })
    .filter(Boolean)
    .join("");
  return parts ? `<div class="clip-analysis-chords" aria-hidden="true">${parts}</div>` : "";
}

function selectionLabel(store) {
  const project = store.project;
  const ids = project.selectedClipIds || [];
  if (ids.length > 1) return `${ids.length} 个片段已选中`;
  const sel = project.selectedClipId ? store.findClip(project.selectedClipId) : null;
  if (sel) {
    const file = store.getFile(sel.clip.fileId);
    return `${shortName(file?.name || sel.clip.id)} · 第 ${sel.clip.startBeat.toFixed(2)} 拍`;
  }
  const track = project.tracks.find((t) => t.id === project.selectedTrackId);
  return track ? `已选中音轨：${track.name}` : "未选中片段";
}

function automationPointsHtml(label, points = []) {
  if (!points.length) return `<span>${label}：暂无</span>`;
  const text = points
    .slice(0, 4)
    .map((point) => `${point.beat.toFixed(2)}拍=${point.value.toFixed(2)}`)
    .join(" / ");
  const more = points.length > 4 ? ` / +${points.length - 4}` : "";
  return `<span>${label}：${escapeHtml(text + more)}</span>`;
}


function formatEffectNames(effects = []) {
  if (!effects.length) return "—";
  return effects
    .map((fx) => {
      const normalized = normalizeEffectInstance(fx);
      const def = getEffectDefinition(normalized.pluginId);
      const name = def?.shortName || normalized.name || normalized.type || "FX";
      const label = normalized.bypass ? `(${name})` : name;
      return `<span class="track-effect-chip"><button type="button" class="track-effect-link" data-track-open-effect="${escapeHtml(normalized.id)}" title="打开 ${escapeHtml(name)}">${escapeHtml(label)}</button><button type="button" class="track-effect-remove" data-track-remove-effect="${escapeHtml(normalized.id)}" title="删除 ${escapeHtml(name)}" aria-label="删除 ${escapeHtml(name)}">删</button></span>`;
    })
    .join(" ");
}

function effectOptionsHtml() {
  const plugins = listEffectPlugins();
  const builtins = plugins.filter((fx) => fx.provider === "builtin");
  const natives = plugins.filter((fx) => fx.provider !== "builtin");
  const option = (fx) =>
    `<option value="${fx.id}">${escapeHtml(fx.shortName)}</option>`;
  const groups = [];
  if (builtins.length) {
    groups.push(`<optgroup label="内置效果">${builtins.map(option).join("")}</optgroup>`);
  }
  if (natives.length) {
    groups.push(`<optgroup label="本机插件（已扫描）">${natives.map(option).join("")}</optgroup>`);
  }
  return groups.join("");
}

function trackOptionsHtml(store, currentTrackId) {
  return store.project.tracks
    .filter((track) => track.id !== currentTrackId)
    .map((track) => `<option value="${escapeHtml(track.id)}">${escapeHtml(track.name)}</option>`)
    .join("");
}

function effectKindLabel(fx, def) {
  const provider = fx.provider || def?.provider || "builtin";
  if (provider === "builtin") return "实时";
  if (fx.hostManaged || def?.hostManaged) return `${fx.format || def?.format || "本机"} 宿主已识别`;
  return `${fx.format || def?.format || "本机"} 已扫描`;
}

function effectNote(fx, def) {
  const provider = fx.provider || def?.provider || "builtin";
  if (provider === "builtin") return def?.params?.length ? "浏览器音频引擎" : "暂无可编辑参数。";
  if (fx.hostManaged || def?.hostManaged) {
    if (isKnownUnsupportedNativePlugin(fx)) {
      return "VST3 宿主已识别，但 Ozone 11 当前无法进入音频处理状态；请改用 iZotope: Ozone 11（AU）。";
    }
    const ports = fx.audioPorts || def?.audioPorts;
    const input = ports?.inputs?.[0]?.channels;
    const output = ports?.outputs?.[0]?.channels;
    const portText = input || output ? `音频端口：输入 ${input || 0}ch / 输出 ${output || 0}ch。` : "";
    const code = [fx.componentManufacturer || def?.componentManufacturer, fx.componentSubType || def?.componentSubType]
      .filter(Boolean)
      .join(" / ");
    const audioReady = fx.audioReady !== false && def?.audioReady !== false;
    const capabilityText = audioReady
      ? "支持播放前处理与离线音频渲染。"
      : (fx.note || def?.note || "音频处理能力尚未验证。");
    if (code) return `宿主已识别该插件：${code}。${portText}${capabilityText}`;
    return `宿主已识别该插件；${portText}${capabilityText}`;
  }
  return "已完成插件扫描，但该插件尚未完成本地音频宿主验证，暂不能参与播放或导出。";
}
