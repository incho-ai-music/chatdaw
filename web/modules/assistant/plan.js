import { getAgentActionRisk, validateAgentToolArgs, previewMidiTransform, transformMidiNotes, getMusicRevision } from "../editing/commands.js";
import { resolveAgentToolArgs, getAgentFileReferenceKind } from "../editing/tool-context.js";
import { prepareAccompanimentDraft } from "../editing/accompaniment.js";
import { prepareChordRangeCopy, prepareChordTrackEdit } from "../editing/chord-track.js";
import { prepareSongSectionEdit } from "../editing/song-sections.js";

export const READ_ONLY_AGENT_TOOLS = new Set([
  "get_project_state", "list_effect_plugins", "validate_export_readiness",
  "analyze_audio_file", "analyze_mix", "get_mix_plan", "get_mix_plan_options",
  "get_agent_templates", "get_plugin_runtime_status", "check_plugin_environment",
  "generate_lrc", "align_lrc",
]);

export function validateAgentToolCalls(calls) {
  if (!Array.isArray(calls) || calls.length > 32) throw new Error("助手工具列表无效，单轮最多支持 32 步");
  const ids = new Set();
  for (const call of calls) {
    if (typeof call?.id !== "string" || !call.id.trim() || ids.has(call.id) || call.type !== "function"
      || typeof call.function?.name !== "string" || !/^[a-z][a-z0-9_]*$/.test(call.function.name)) throw new Error("助手工具调用需要唯一 ID 和有效函数名");
    ids.add(call.id);
  }
  return calls;
}

export function buildAgentToolPlans(store, calls) {
  validateAgentToolCalls(calls);
  const previewMidiSequence = calls.every(call => ["transform_midi_notes", "get_project_state"].includes(call.function.name));
  const midiProjection = previewMidiSequence ? { project: structuredClone(store.project), emit() {} } : null;
  let latestFileProducer = null, latestGeneratedProducer = null;
  let createdObject = false, priorWrites = false, sectionEditInPlan = false, chordEditInPlan = false;
  const objectIds = new Set();
  function collectIds(value) {
    if (!value || typeof value !== "object") return;
    if (typeof value.id === "string") objectIds.add(value.id);
    for (const item of Object.values(value)) collectIds(item);
  }
  collectIds(store.project);
  function rejectPreboundOwner(raw, resolved) {
    for (const [key, value] of Object.entries(resolved || {})) {
      if (/^(trackIds?|returnId|effectId|takeId|clipIds?|noteIds?|regionId|busId)$|(?:Track|Return|Effect|Take|Clip|Note|Region)Ids?$/.test(key)) {
        const values = Array.isArray(value) ? value : [value];
        const originals = Array.isArray(raw?.[key]) ? raw[key] : [raw?.[key]];
        if (values.some((id, index) => objectIds.has(id) && originals[index] !== id)) {
          const error = new Error("计划先新增了对象，后续名称或当前选择可能指向旧对象；请使用现有对象的稳定 ID，或新增完成后重新读取工程");
          error.code = "unresolved-future-owner";
          throw error;
        }
      }
      if (value && typeof value === "object") rejectPreboundOwner(raw?.[key], value);
    }
  }
  return calls.map(call => {
    let args;
    try {
      if (call.function.arguments !== undefined && typeof call.function.arguments !== "string") throw new Error("not JSON text");
      args = JSON.parse(call.function.arguments ?? "{}");
      if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("not an object");
    } catch {
      const error = new Error(`${call.function.name} 的参数 JSON 无效；计划未执行，请重新生成参数对象`);
      error.code = "invalid-tool-arguments";
      throw error;
    }
    const name = call.function.name;
    if (name === "generate_music") {
      delete args.musicProvider;
      delete args.musicRevision;
    }
    if ((chordEditInPlan && !READ_ONLY_AGENT_TOOLS.has(name)) || (name === "edit_chord_track" && priorWrites)) { const error = new Error("和弦编辑本批只允许一个写操作；先完成修改，再读取工程并规划后续步骤"); error.code = "chord-edit-plan-boundary"; throw error; }
    if ((sectionEditInPlan && !READ_ONLY_AGENT_TOOLS.has(name)) || (name === "edit_song_section" && priorWrites)) { const error = new Error("段落编辑本批只允许一个写操作；请先完成标记修改，再读取新工程并规划后续步骤"); error.code = "section-edit-plan-boundary"; throw error; }
    if (["create_accompaniment", "copy_chord_range", "edit_song_section", "edit_chord_track"].includes(name)) delete args.confirmed;
    const stableFileId = (store.project.files || []).some(file => file.id === args.fileId);
    const kind = stableFileId ? null : getAgentFileReferenceKind(args.fileId);
    const fileDependency = kind === "generated" ? latestGeneratedProducer : kind === "latest" ? latestFileProducer : null;
    const resolved = resolveAgentToolArgs(store, name, args, { deferFileReference: Boolean(fileDependency) });
    if (createdObject) rejectPreboundOwner(args, resolved);
    validateAgentToolArgs(name, resolved);
    if (name === "generate_music") resolved.musicRevision = getMusicRevision();
    let midiPreview, accompanimentPreview, chordCopyPreview, sectionEditPreview, chordEditPreview;
    if (name === "edit_chord_track") { chordEditPreview = prepareChordTrackEdit(store, resolved).preview; chordEditInPlan = true; }
    if (name === "edit_song_section") { sectionEditPreview = prepareSongSectionEdit(store, resolved).preview; sectionEditInPlan = true; }
    if (name === "copy_chord_range") {
      if (priorWrites) { const error = new Error("和弦复制须基于当前工程确认；请先完成前置修改，再读取工程并规划复制"); error.code = "chord-copy-plan-boundary"; throw error; }
      const p = prepareChordRangeCopy(store, resolved).preview;
      chordCopyPreview = { sourceCount: p.sourceCount, copies: p.copies, addedCount: p.events.length, startBeat: p.startBeat, endBeat: p.endBeat };
    }
    if (name === "create_accompaniment") {
      if (priorWrites) {
        const error = new Error("伴奏须基于已确认的当前和弦与时序；请先完成前置修改，再重新规划伴奏，不能确认旧状态的数量");
        error.code = "accompaniment-plan-boundary";
        throw error;
      }
      if (fileDependency) throw new Error("伴奏需要已存在且已核对的和弦分析；前置素材交付后请重新读取工程再规划");
      const preview = prepareAccompanimentDraft(store, resolved).preview;
      accompanimentPreview = { sourceName: preview.sourceName, noteCount: preview.noteCount, chordCount: preview.chordCount, trackCount: preview.tracks.length, startBeat: preview.startBeat, endBeat: preview.endBeat };
      if (preview.sourceSection) Object.assign(accompanimentPreview, { sourceSection: preview.sourceSection, sourceRange: preview.sourceRange });
    }
    if (name === "transform_midi_notes" && store.project.tracks.some(track => track.id === resolved.trackId)) {
      const target = store.project.tracks.find(track => track.id === resolved.trackId);
      if (resolved.scope === "selection" && resolved.noteIds === undefined) resolved.noteIds = [...(target.selectedMidiNoteIds || [])];
      const preview = previewMidiTransform(midiProjection || store, resolved);
      if (previewMidiSequence) {
        midiPreview = { scope: preview.scope, total: preview.total, changed: preview.changed, regionCount: preview.regionChanges.length };
        transformMidiNotes(midiProjection, resolved);
      }
    }
    if (/^(create_|duplicate_|add_|begin_)/.test(name)) createdObject = true;
    if (!READ_ONLY_AGENT_TOOLS.has(name)) priorWrites = true;
    if (["generate_music"].includes(name)) latestGeneratedProducer = call.id;
    if (["generate_music", "render_clip_with_plugins"].includes(name)) latestFileProducer = call.id;
    return { call, name, args: resolved, risk: getAgentActionRisk(name, resolved), mutates: !READ_ONLY_AGENT_TOOLS.has(name), ...(fileDependency ? { fileDependency } : {}), ...(midiPreview ? { midiPreview } : {}), ...(accompanimentPreview ? { accompanimentPreview } : {}), ...(chordCopyPreview ? { chordCopyPreview } : {}), ...(sectionEditPreview ? { sectionEditPreview } : {}), ...(chordEditPreview ? { chordEditPreview } : {}) };
  });
}

export function bindAgentFileResult(store, plan, verifiedFileResults) {
  if (!plan.fileDependency) return plan.args;
  const ids = verifiedFileResults.get(plan.fileDependency);
  const generatedOnly = getAgentFileReferenceKind(plan.args.fileId) === "generated";
  const file = Array.isArray(ids) && ids.length && store.project.files.find(item => item.id === ids[0]
    && (!generatedOnly || item.source === "suno" || item.generationProvider === "yinchao" || item.sunoTaskId || item.sunoRequestId || item.sunoTrackId));
  if (!file) {
    const error = new Error("前置素材步骤未交付可用结果，后续操作未回退到旧素材，请重新确认计划");
    error.code = "unavailable-file-dependency";
    throw error;
  }
  return { ...plan.args, fileId: file.id };
}
