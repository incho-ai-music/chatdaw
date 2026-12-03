import { buildAgentProjectContext } from "../editing/tool-context.js";
import { resumeMusicGeneration, restartMusicGeneration } from "../editing/commands.js";
import { initMusicRecovery } from "./music-recovery.js";
import { verifyToolOutcome } from "../editing/outcome.js";
import { releaseOperation } from "../editing/operations.js";
import { mountOperationControls } from "./operation-audit.js";
import { buildAgentToolPlans, bindAgentFileResult, READ_ONLY_AGENT_TOOLS, validateAgentToolCalls } from "./plan.js";
import { assertExecutionActive, attachToolOutcome, captureExecutionState, matchesExecutionState, runGuardedAgentTool, settlePendingToolCalls, supportsSnapshotAudit } from "./execution.js";

const AGENT_MEMORY_KEY = "chatdaw-agent-memory-v1";
const AGENT_ACTION_LABELS = {
  edit_chord_track: "编辑工程和弦轨",
  edit_song_section: "编辑段落标记",
  add_clip_to_track: "上轨音频素材",
  add_clip_to_new_track: "新建音轨并上轨",
  create_track: "新建音轨",
  create_midi_track: "新建 MIDI 音轨",
  duplicate_track: "复制音轨",
  delete_track: "删除音轨",
  set_track_volume: "调整音轨音量",
  set_track_pan: "调整音轨声像",
  batch_set_track_mix: "批量调整音轨混音",
  set_plugin_param: "调整插件参数",
  add_plugin_to_track: "插入效果器",
  remove_effect: "移除效果器",
  apply_mix_template: "应用混音模板",
  get_mix_plan: "生成 AI 混音方案",
  get_mix_plan_options: "生成多套 AI 混音方案",
  apply_mix_plan: "应用 AI 混音方案",
  get_plugin_runtime_status: "检查插件运行状态",
  check_plugin_environment: "检查工程插件环境",
  rebind_plugin_instance: "重新绑定插件实例",
  analyze_audio_file: "分析音频素材",
  analyze_music_file: "分析主调、节奏与和弦",
  generate_music: "生成音乐素材",
  create_accompaniment: "创建本地 MIDI 伴奏",
  copy_chord_range: "复制和弦进行",
  generate_image: "制作专辑封面",
  generate_lrc: "制作 LRC 歌词",
  align_lrc: "精准制作 LRC 打轴",
  render_clip_with_plugins: "渲染片段效果",
  transpose_midi_notes: "MIDI 音符移调",
  set_midi_velocity: "调整 MIDI 力度",
  transform_midi_notes: "批量变换 MIDI 音符",
};

function findAgentTrack(store, trackId) {
  return (store?.project?.tracks || []).find((track) => track.id === trackId)
    || (store?.project?.returns || []).find((track) => track.id === trackId)
    || null;
}

function findAgentEffect(store, effectId) {
  const owners = [...(store?.project?.tracks || []), ...(store?.project?.returns || [])];
  for (const owner of owners) {
    const effect = (owner.effects || []).find((item) => item.id === effectId);
    if (effect) return { owner, effect };
  }
  return null;
}

function findAgentClip(store, clipId) {
  for (const track of store?.project?.tracks || []) {
    const clip = (track.clips || []).find((item) => item.id === clipId);
    if (clip) return { track, clip };
  }
  return null;
}

export function verifyAgentMutation(store, name, args = {}, result = {}, beforeSnapshot = null) {
  return verifyToolOutcome(store, name, args, result, beforeSnapshot);
}

export function initAgent(store, engine, { chooseAccompaniment, openTextSettings } = {}) {
  const panel = document.getElementById("panel-agent");
  const log = document.getElementById("chat-log");
  const form = document.getElementById("chat-form");
  const input = document.getElementById("chat-input");
  const sendButton = document.getElementById("chat-send");
  let messages = [];
  let busy = false;
  let activeRun = null;
  const operationReceipts = new Set(), operationViews = new Set();
  function captureOperation(run, receipt) {
    if (activeRun !== run) { releaseOperation(store, receipt); return; }
    operationReceipts.add(receipt);
    return receipt;
  }
  let assistantMemory = loadMemory();
  const musicRecovery = initMusicRecovery(store, log, {
    isBusy: () => busy,
    resume: requestId => recoverMusic(requestId, false),
    restart: requestId => recoverMusic(requestId, true),
  });
  async function recoverMusic(requestId, replacement) {
    const run = { controller: new AbortController(), messages, auditEntries: [] };
    activeRun = run; setBusy(true);
    let operation;
    try {
      const files = await (replacement ? restartMusicGeneration : resumeMusicGeneration)(store, requestId, { signal: run.controller.signal, confirmed: replacement,
        onOperationCommitted: receipt => { operation = captureOperation(run, receipt); } });
      assertCurrentRun(run);
      const tracks = files.map(file => ({ id: file.id, name: file.name, title: file.sunoTitle, lyrics: file.sunoLyrics || "", style: file.sunoStyle || "" }));
      run.messages.push({ role: "assistant", content: `音乐任务已由用户${replacement ? "确认另建并完成" : "手动续接并完成"}交付，当前工程中的歌曲资料：${JSON.stringify({ tracks })}` });
      renderAgentMusicResult({ tracks });
      if (operation) renderAgentAudit([{ description: replacement ? "另建创作结果" : "续接原音乐任务", operation, restorable: false, status: "completed" }]);
      addBubble("system", replacement ? `新创作已完成交付：${files.length} 首；原任务记录仍保留。` : `原音乐任务已完成交付：${files.length} 首。未重新生成歌曲。`);
    } catch (error) {
      if (activeRun === run) addBubble("system", run.controller.signal.aborted ? "已停止本次查询，原音乐任务记录仍保留" : `续接未完成：${error.message}`);
    } finally {
      if (activeRun === run) { activeRun = null; setBusy(false); }
    }
  }

  function updateAgentContext() {
    const context = buildAgentProjectContext(store);
    const track = context.selectedTrack;
    const selection = context.timeSelection;
    const kinds = { audio: "音频", midi: "MIDI", bus: "总线", return: "Return" };
    const beatsPerBar = Math.max(1, Number(context.timeSignature?.[0]) || 4)
      * 4 / Math.max(1, Number(context.timeSignature?.[1]) || 4);
    const hasSelection = Boolean(selection?.enabled || context.selectedClip);
    const selectionLabel = selection?.enabled
      ? `第 ${Math.floor(selection.startBeat / beatsPerBar) + 1}–${Math.max(1, Math.ceil(selection.endBeat / beatsPerBar))} 小节`
      : context.selectedClip ? `片段 · ${context.selectedClip.fileName}` : `${context.bpm || 120} BPM`;
    const labels = {
      "agent-context-project": context.name,
      "agent-context-track": track ? `${kinds[track.kind] || "音轨"} · ${track.name}` : "未选轨道",
      "agent-context-selection": selectionLabel,
    };
    for (const [id, label] of Object.entries(labels)) {
      const el = document.getElementById(id);
      if (el) { el.textContent = label; el.title = label; }
    }
    for (const id of ["agent-context-track", "agent-scope-track"]) {
      const el = document.getElementById(id);
      if (el) el.dataset.active = String(Boolean(track));
    }
    for (const id of ["agent-context-selection", "agent-scope-selection"]) {
      const el = document.getElementById(id);
      if (el) el.dataset.active = String(hasSelection);
    }
  }
  updateAgentContext();
  store.subscribe(updateAgentContext);

  function loadMemory() {
    try {
      const parsed = JSON.parse(localStorage.getItem(AGENT_MEMORY_KEY) || "[]");
      return Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string").slice(-8) : [];
    } catch {
      return [];
    }
  }

  function rememberPreference(text) {
    const match = String(text).match(/(?:请记住|记住|以后(?:默认)?|我的(?:制作)?偏好(?:是)?)[：:\s]*(.+)$/i);
    if (!match) return;
    const preference = match[1].trim().slice(0, 240);
    if (!preference || assistantMemory.includes(preference)) return;
    assistantMemory = [...assistantMemory, preference].slice(-8);
    localStorage.setItem(AGENT_MEMORY_KEY, JSON.stringify(assistantMemory));
    addBubble("system", `已记住制作偏好：${preference}`);
  }

  function formatPreviewArgs(args = {}) {
    return Object.entries(args)
      .filter(([key]) => key !== "confirmed")
      .map(([key, value]) => `${key}=${typeof value === "object" ? JSON.stringify(value) : String(value)}`)
      .join(" · ");
  }

  function formatAgentChange(name, args = {}) {
    if (name === "transform_midi_notes") {
      const parts = [args.scope === "selection" || args.noteIds ? "所选音符" : "整轨音符"];
      if (args.startBeat !== undefined || args.endBeat !== undefined) parts.push(`${args.startBeat ?? 0}–${args.endBeat ?? "末尾"} 拍（按音符起点）`);
      if (args.transposeSemitones !== undefined) parts.push(`移调 ${Number(args.transposeSemitones) >= 0 ? "+" : ""}${args.transposeSemitones} 半音`);
      if (args.moveBeats !== undefined) parts.push(`移动 ${args.moveBeats} 拍`);
      if (args.timingScale !== undefined) parts.push(`时间 ×${args.timingScale}`);
      if (args.durationScale !== undefined) parts.push(`时值 ×${args.durationScale}`);
      if (args.velocityScale !== undefined) parts.push(`力度 ×${Math.round(Number(args.velocityScale) * 100)}%`);
      if (args.velocityDelta !== undefined) parts.push(`力度增量 ${args.velocityDelta}`);
      if (args.velocityValue !== undefined) parts.push(`固定力度 ${Math.round(Number(args.velocityValue) * 127)}/127`);
      return parts.join(" · ");
    }
    if (name === "set_track_volume") {
      const db = args.volumeDb !== undefined ? ` · ${args.volumeDb} dB` : "";
      return `音量 ${(Number(args.volume) * 100).toFixed(1)}%${db}`;
    }
    if (name === "set_track_pan") return `声像 ${Number(args.pan).toFixed(2)}`;
    if (name === "batch_set_track_mix") {
      const changes = [];
      if (args.volume !== undefined) changes.push(`音量 ${(Number(args.volume) * 100).toFixed(1)}%`);
      if (args.pan !== undefined) changes.push(`声像 ${Number(args.pan).toFixed(2)}`);
      if (args.mute !== undefined) changes.push(args.mute ? "静音" : "取消静音");
      if (args.solo !== undefined) changes.push(args.solo ? "独奏" : "取消独奏");
      return changes.join("、") || "批量混音参数";
    }
    if (name === "set_plugin_param") return `参数 ${args.paramId || ""} = ${args.value}`;
    if (name === "toggle_plugin_bypass") return args.bypass ? "启用旁路" : "恢复处理";
    if (name === "add_plugin_to_track") return `插件 ${args.pluginId || ""}`;
    if (name === "remove_effect") return "移除效果器";
    if (name === "apply_mix_plan") return `方案 ${args.plan?.summary || args.plan?.id || "已生成"}`;
    if (name === "generate_image") return "";
    if (name === "generate_music") {
      return `创作歌曲 · ${args.title || "未命名"}`;
    }
    if (name === "generate_lrc") {
      return `制作歌词文件 · ${args.title || "歌词"}`;
    }
    if (name === "align_lrc") {
      return `校准歌词时间轴 · ${args.title || "当前音频"}`;
    }
    return formatPreviewArgs(args);
  }

  function describeAgentAction(name, args = {}, contextStore = null, midiPreview = null, accompanimentPreview = null, chordCopyPreview = null, sectionEditPreview = null, chordEditPreview = null) {
    if (name === "edit_chord_track") {
      const p = chordEditPreview, beat = v => Number.isInteger(v) ? v.toFixed(2) : String(v);
      const suffix = { major: "", minor: "m", major7: "maj7", minor7: "m7", dominant7: "7" };
      const describe = e => `${e.root === null ? "N.C." : e.root + suffix[e.quality]}（${e.id}）第 ${beat(e.startBeat)}–${beat(e.startBeat + e.durationBeats)} 拍，时长 ${beat(e.durationBeats)} 拍`;
      if (!p) return `编辑工程和弦轨：${{ append: "追加明确进行", update: "修改指定段", delete: "删除指定段", transpose: "整轨移调" }[args.action] || "待核对操作"}`;
      const details = p.action === "append" ? `追加和弦进行：${p.after.map(describe).join("；")}`
        : p.action === "delete" ? `删除和弦段：${p.before.map(describe).join("；")}`
        : `${p.action === "transpose" ? `整轨移调 ${p.semitones > 0 ? "+" : ""}${p.semitones} 半音（N.C.不变）` : "修改和弦段"}；修改前 ${p.before.map(describe).join("；")}；修改后 ${p.after.map(describe).join("；")}`;
      return `${details}。仅修改全局和弦标记，不改音频、MIDI或已有伴奏。`;
    }
    if (name === "edit_song_section") {
      const p = sectionEditPreview, types = { intro: "前奏", verse: "主歌", prechorus: "预副歌", chorus: "副歌", bridge: "桥段", instrumental: "间奏", outro: "尾奏", custom: "自定义" };
      const beat = value => Number.isInteger(value) ? value.toFixed(2) : String(value);
      const describe = section => `「${section.name}」· ${types[section.type]} · ${beat(section.startBeat)}–${beat(section.startBeat + section.durationBeats)} 拍 · 时长 ${beat(section.durationBeats)} 拍`;
      return `${{ add: "新增", update: "修改", delete: "删除" }[args.action]}段落标记${p ? args.action === "update" ? ` · 修改前 ${describe(p.previousSection)} → 修改后 ${describe(p.section)}` : ` · ${describe(p.section)}` : ""} · 仅标记，不移动或删除音频/MIDI，不重写已有伴奏`;
    }
    if (name === "copy_chord_range") {
      const p = chordCopyPreview;
      return `复制工程和弦轨 · 来源 ${args.sourceRange.startBeat.toFixed(2)}–${args.sourceRange.endBeat.toFixed(2)} 拍 · 新增 ${p?.copies ?? args.copies ?? 1} 份（不含原段）${p ? ` / ${p.addedCount} 段 · 目标 ${p.startBeat.toFixed(2)}–${p.endBeat.toFixed(2)} 拍` : ""} · 保留休止与空白，不覆盖原和弦，不改音频/MIDI`;
    }
    if (name === "create_accompaniment") {
      const styles = { sustain: "长和弦", arpeggio: "分解和弦", pulse: "节奏和弦" };
      const suffixes = { major: "", minor: "m", major7: "maj7", minor7: "m7", dominant7: "7" };
      const source = args.mode === "chord-track" ? accompanimentPreview?.sourceName || "工程和弦轨" : args.mode === "rhythm" ? "节奏区间" : args.mode === "manual" ? (args.chords || []).map(c => c.root ? `${c.root}${suffixes[c.quality]} ${c.durationBeats} 拍` : `N.C. ${c.durationBeats} 拍`).join(" / ") : (contextStore || store).getFile(args.fileId)?.name || args.fileId;
      const requestedParts = args.parts || (args.mode === "rhythm" ? ["drums"] : ["chords", "bass"]);
      const parts = requestedParts.map(p => p === "drums" ? "电子鼓" : p === "chords" ? args.instrument === "synth" ? "合成器和弦" : "钢琴和弦" : "合成贝斯").join("、");
      const found = args.clipId ? (contextStore || store).findClip(args.clipId) : null;
      const sourceRange = args.sourceRange || accompanimentPreview?.sourceRange;
      const scope = args.mode === "analysis" ? found ? ` · ${found.track.name} · 第 ${found.clip.startBeat} 拍片段` : " · 整份素材"
        : sourceRange ? ` · 来源 ${sourceRange.startBeat.toFixed(2)}–${sourceRange.endBeat.toFixed(2)} 拍` : "";
      const impact = accompanimentPreview ? ` · ${sourceRange ? "输出 " : ""}${accompanimentPreview.startBeat.toFixed(2)}–${accompanimentPreview.endBeat.toFixed(2)} 拍 · ${accompanimentPreview.chordCount ? `${accompanimentPreview.chordCount} 段和弦 · ` : ""}新增 ${accompanimentPreview.trackCount} 轨 / ${accompanimentPreview.noteCount} 音符` : "";
      const groove = requestedParts.includes("drums") ? ` · ${args.drumPattern === "sixteenth" ? "流行十六分" : "流行八分"} · 密度 ${{ low: "疏", normal: "标准", high: "密" }[args.drumDensity || "normal"]}` : "";
      return `本地 MIDI 伴奏 · ${source}${scope} · ${requestedParts.every(p => p === "drums") ? "鼓组" : styles[args.style || "arpeggio"]} · ${parts}${groove} · 力度 ${Math.round((args.velocity ?? 0.72) * 127)}/127${impact} · 不上传音频、不消耗生歌额度、不覆盖原轨`;
    }
    const label = AGENT_ACTION_LABELS[name] || name;
    const track = contextStore && args.trackId ? findAgentTrack(contextStore, args.trackId) : null;
    const effect = contextStore && args.effectId ? findAgentEffect(contextStore, args.effectId)?.effect : null;
    const clip = contextStore && args.clipId ? findAgentClip(contextStore, args.clipId) : null;
    const batchTracks = contextStore && Array.isArray(args.trackIds)
      ? args.trackIds.map((id) => findAgentTrack(contextStore, id)?.name || id)
      : [];
    const target = track?.name
      || effect?.name
      || clip?.track?.name
      || (batchTracks.length ? `${batchTracks.slice(0, 3).join("、")}${batchTracks.length > 3 ? ` 等 ${batchTracks.length} 条音轨` : ""}` : "")
      || args.templateId
      || args.trackId
      || args.clipId
      || args.effectId
      || "";
    const details = formatAgentChange(name, args);
    const impact = midiPreview ? ` · 范围 ${midiPreview.total} 个音符，预计变更 ${midiPreview.changed} 个${midiPreview.regionCount ? ` · 同步扩展 ${midiPreview.regionCount} 个 Region` : ""}` : "";
    return `${label}${target ? ` · 目标 ${target}` : ""}${details ? ` · ${details}` : ""}${impact}`;
  }

  function addBubble(role, text) {
    const div = document.createElement("div");
    div.className = `bubble ${role}`;
    div.textContent = text;
    log.appendChild(div);
    log.scrollTop = log.scrollHeight;
    return div;
  }

  function renderAgentImageResult(result) {
    if (!result?.imageDataUri) return;
    const wrap = document.createElement("div");
    wrap.className = "bubble assistant agent-image-result";
    const title = document.createElement("strong");
    title.textContent = "专辑封面已生成";
    const image = document.createElement("img");
    image.src = result.imageDataUri;
    image.alt = "AI 生成图片";
    image.loading = "lazy";
    const actions = document.createElement("div");
    const download = document.createElement("a");
    download.href = result.imageDataUri;
    download.download = "chatdaw-cover.png";
    download.textContent = "下载图片";
    actions.appendChild(download);
    wrap.append(title, image, actions);
    log.appendChild(wrap);
    log.scrollTop = log.scrollHeight;
  }

  function renderAgentLrcResult(result) {
    if (!result?.lrc) return;
    const wrap = document.createElement("div");
    wrap.className = "bubble assistant agent-lrc-result";
    const title = document.createElement("strong");
    title.textContent = "已生成 LRC 歌词";
    const meta = document.createElement("span");
    meta.className = "agent-lrc-meta";
    meta.textContent = result.fileName || "chatdaw-lyrics.lrc";
    const preview = document.createElement("pre");
    preview.className = "agent-lrc-preview";
    preview.textContent = result.lrc;
    const actions = document.createElement("div");
    actions.className = "agent-lrc-actions";
    const download = document.createElement("a");
    download.href = result.downloadUri || `data:text/plain;charset=utf-8,${encodeURIComponent(result.lrc)}`;
    download.download = result.fileName || "chatdaw-lyrics.lrc";
    download.textContent = "下载 LRC";
    const copy = document.createElement("button");
    copy.type = "button";
    copy.textContent = "复制歌词";
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(result.lrc);
        copy.textContent = "已复制";
        window.setTimeout(() => { copy.textContent = "复制歌词"; }, 1400);
      } catch {
        copy.textContent = "复制失败";
      }
    });
    actions.append(download, copy);
    wrap.append(title, meta, preview, actions);
    log.appendChild(wrap);
    log.scrollTop = log.scrollHeight;
  }

  function renderAgentMusicResult(result) {
    const tracks = Array.isArray(result?.tracks) ? result.tracks : [];
    if (!tracks.length) return;
    const wrap = document.createElement("div");
    wrap.className = "bubble assistant agent-music-result";
    const title = document.createElement("strong");
    title.textContent = `已生成 ${tracks.length} 首歌曲`;
    const meta = document.createElement("span");
    meta.className = "agent-music-meta";
    meta.textContent = "歌曲已加入素材区；歌词可在下方查看";
    wrap.append(title, meta);

    tracks.forEach((track, index) => {
      const card = document.createElement("div");
      card.className = "agent-music-track";
      const heading = document.createElement("strong");
      heading.textContent = `${index + 1}. ${track.title || track.name || "未命名歌曲"}`;
      const fileMeta = document.createElement("span");
      fileMeta.className = "agent-music-meta";
      fileMeta.textContent = track.name || "已加入素材区";
      const lyrics = document.createElement("pre");
      lyrics.className = "agent-music-lyrics";
      lyrics.textContent = track.lyrics || "暂无歌词文本";
      const actions = document.createElement("div");
      actions.className = "agent-music-actions";
      const copy = document.createElement("button");
      copy.type = "button";
      copy.textContent = "复制歌词";
      copy.disabled = !track.lyrics;
      copy.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(track.lyrics);
          copy.textContent = "已复制";
          window.setTimeout(() => { copy.textContent = "复制歌词"; }, 1400);
        } catch {
          copy.textContent = "复制失败";
        }
      });
      actions.appendChild(copy);
      card.append(heading, fileMeta, lyrics, actions);
      wrap.appendChild(card);
    });
    log.appendChild(wrap);
    log.scrollTop = log.scrollHeight;
  }

  const clearMemoryButton = document.getElementById("agent-clear-memory");
  clearMemoryButton?.addEventListener("click", () => {
    assistantMemory = [];
    localStorage.removeItem(AGENT_MEMORY_KEY);
    addBubble("system", "已清除助手记忆");
  });

  addBubble(
    "system",
    "ChatDaw 助手可问答、生成素材、编曲和混音。涉及本机插件时，会按当前宿主能力执行离线或实时处理。"
  );

  function setBusy(next) {
    busy = next;
    for (const view of operationViews) view.refresh();
    musicRecovery.render();
    form.toggleAttribute("aria-busy", next);
    input.disabled = next;
    if (panel) panel.dataset.busy = String(next);
    const statusText = document.getElementById("agent-status-text");
    if (statusText) statusText.textContent = next ? "处理中" : "就绪";
    if (sendButton) {
      // 处理中时发送按钮变为取消入口，不能被 disabled，否则用户无法中止请求。
      sendButton.disabled = false;
      sendButton.textContent = next ? "取消" : "发送";
      sendButton.title = next ? "取消当前助手请求" : "发送";
    }
  }

  window.addEventListener("chatdaw:clear-conversation", () => {
    activeRun?.controller.abort();
    activeRun = null;
    for (const view of operationViews) view.dispose(); operationViews.clear();
    for (const receipt of operationReceipts) releaseOperation(store, receipt); operationReceipts.clear();
    messages = [];
    log.replaceChildren();
    setBusy(false);
    addBubble("system", "已创建新工程。已保存的助手偏好仍保留。");
  });

  let composingInput = false, compositionSettling = false;
  input.addEventListener("compositionstart", () => { composingInput = true; });
  input.addEventListener("compositionend", () => { composingInput = false; compositionSettling = true; setTimeout(() => { compositionSettling = false; }, 0); });
  input.setAttribute("aria-keyshortcuts", "Enter Meta+Enter Control+Enter");
  input.addEventListener("keydown", (event) => {
    if (composingInput || compositionSettling || event.isComposing || event.keyCode === 229 || event.key !== "Enter" || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (!event.repeat && !busy && input.value.trim()) form.requestSubmit();
  });

  function requestPlanConfirmation(plans, signal, contextStore = store, preparedDrafts = new Set()) {
    return new Promise((resolve) => {
      const wrap = document.createElement("div");
      wrap.className = "agent-plan-confirmation";
      const title = document.createElement("strong");
      title.textContent = `执行计划 · 共 ${plans.length} 步`;
      const detail = document.createElement("span");
      const context = buildAgentProjectContext(contextStore);
      const selected = context.selectedTrack?.name || context.selectedClip?.fileName;
      detail.textContent = `请确认以下操作${selected ? `；当前选择：${selected}` : ""}。`;
      const list = document.createElement("ol");
      list.className = "agent-plan-list";
      for (const plan of plans) {
        const item = document.createElement("li");
        const description = document.createElement("span");
        const describe = () => `${plan.auditionVariant ? `草稿 ${plan.auditionVariant} · ` : ""}${describeAgentAction(plan.name, plan.args, contextStore, plan.midiPreview, plan.accompanimentPreview, plan.chordCopyPreview, plan.sectionEditPreview, plan.chordEditPreview)}`;
        description.textContent = describe(); item.append(description);
        if (plan.name === "create_accompaniment" && chooseAccompaniment) {
          const button = document.createElement("button"); button.type = "button"; button.dataset.agentAudition = "true"; button.textContent = "试听 / A-B 对比"; button.title = "准备本地试听候选，不写入工程";
          item.append(button);
          button.onclick = async () => {
            if (settled) return; button.disabled = true; confirmButton.disabled = true;
            try {
              const choice = await chooseAccompaniment(structuredClone(plan.args), { signal });
              if (!choice) return;
              if (settled || signal?.aborted) { choice.dispose(); return; }
              try {
                if (!["A", "B"].includes(choice.variant)) throw new Error("试听候选仅支持 A/B");
                const flavor = ["style", "instrument", "velocity", "drumPattern", "drumDensity"];
                for (const key of new Set([...Object.keys(plan.args), ...Object.keys(choice.args)])) if (!flavor.includes(key) && JSON.stringify(plan.args[key]) !== JSON.stringify(choice.args[key])) throw new Error("试听不能更换来源、范围或声部，请重新发起计划");
                const [next] = buildAgentToolPlans(contextStore, [{ id: "audition-selection", type: "function", function: { name: plan.name, arguments: JSON.stringify(choice.args) } }]);
                plan.releaseAccompaniment?.(); preparedDrafts.delete(plan.releaseAccompaniment);
                Object.assign(plan, { args: next.args, accompanimentPreview: next.accompanimentPreview, accompanimentDraft: choice.draft, releaseAccompaniment: choice.dispose, auditionVariant: choice.variant });
                preparedDrafts.add(choice.dispose); description.textContent = describe(); button.textContent = `试听 / A-B 对比 · 已选 ${choice.variant}`;
                confirmButton.textContent = `确认执行计划 · ${choice.variant}`;
              } catch (error) { choice.dispose(); throw error; }
            } catch (error) { detail.textContent = error.message; }
            finally { if (!settled) { button.disabled = false; confirmButton.disabled = false; } }
          };
        }
        if (READ_ONLY_AGENT_TOOLS.has(plan.name)) item.dataset.readonly = "true";
        list.appendChild(item);
      }
      const actions = document.createElement("div");
      const confirmButton = document.createElement("button");
      confirmButton.type = "button";
      confirmButton.dataset.confirm = "yes";
      confirmButton.textContent = "确认执行计划";
      const cancelButton = document.createElement("button");
      cancelButton.type = "button";
      cancelButton.dataset.confirm = "no";
      cancelButton.textContent = "取消计划";
      actions.append(confirmButton, cancelButton);
      wrap.append(title, detail, list, actions);
      log.appendChild(wrap);
      log.scrollTop = log.scrollHeight;
      let settled = false;
      const finish = (accepted) => {
        if (settled) return;
        settled = true;
        if (!accepted) for (const plan of plans) { plan.releaseAccompaniment?.(); preparedDrafts.delete(plan.releaseAccompaniment); }
        wrap.querySelectorAll("button").forEach((button) => { button.disabled = true; });
        wrap.dataset.resolved = "true";
        signal?.removeEventListener("abort", cancel);
        resolve(accepted);
      };
      const cancel = () => finish(false);
      confirmButton.addEventListener("click", () => finish(true), { once: true });
      cancelButton.addEventListener("click", () => finish(false), { once: true });
      signal?.addEventListener("abort", cancel, { once: true });
      if (signal?.aborted) cancel();
    });
  }

  function requestConfirmation(name, args, reason, signal) {
    return requestPlanConfirmation([{ name, args, risk: { reason } }], signal, store);
  }

  function classifyAgentError(error) {
    const message = String(error?.message || error || "未知错误");
    if (/AbortError|请求已取消|已取消/.test(message)) {
      return {
        code: "cancelled",
        label: "请求已取消",
        suggestion: "可以重新发送这条指令，已完成的步骤仍保留在操作审计中。",
        retryable: true,
      };
    }
    if (error?.musicRequestId) {
      return {
        code: "music-resumable", label: "音乐任务已保留",
        suggestion: `原请求未重新提交。可在“未完成的音乐任务”中继续查询；另建一次创作需要再次确认额度。${message}`,
        retryable: true,
      };
    }
    if (/fetch|网络|超时|timeout|502|503|504|服务暂时|代理/.test(message)) {
      return {
        code: "service",
        label: "助手服务暂时不可用",
        suggestion: "检查代理服务或宿主状态后重试；本步尚未确认成功。",
        retryable: true,
      };
    }
    if (/插件|宿主|AU|CLAP|VST3|渲染|音频|原生界面|设备|路由/.test(message)) {
      return {
        code: "host",
        label: "本机插件或音频宿主失败",
        suggestion: "刷新插件运行状态，必要时旁路插件或改用离线渲染后再重试。",
        retryable: true,
      };
    }
    if (/不存在|缺少|必须|请选择|不能|不支持|参数|范围|无效|找不到|未找到|冲突/.test(message)) {
      return {
        code: "input",
        label: "参数或工程对象错误",
        suggestion: "先重新读取当前工程，确认音轨、片段、插件和参数范围。",
        retryable: false,
      };
    }
    return {
      code: "unknown",
      label: "未分类错误",
      suggestion: "建议先跳过此步，保留已完成操作并查看操作审计。",
      retryable: false,
    };
  }

  function requestFailureRecovery(plan, failure, signal, { canRetry = true, canSkip = true } = {}) {
    return new Promise((resolve) => {
      const wrap = document.createElement("div");
      wrap.className = "agent-failure-recovery";
      const title = document.createElement("strong");
      title.textContent = `步骤失败 · ${describeAgentAction(plan.name, plan.args)}`;
      const category = document.createElement("span");
      category.className = "agent-failure-code";
      category.textContent = `${failure.label}（${failure.code}）`;
      const detail = document.createElement("span");
      detail.textContent = failure.suggestion;
      const actions = document.createElement("div");
      const retryButton = document.createElement("button");
      retryButton.type = "button";
      retryButton.dataset.recovery = "retry";
      retryButton.textContent = "重试此步";
      retryButton.disabled = !canRetry;
      const skipButton = document.createElement("button");
      skipButton.type = "button";
      skipButton.dataset.recovery = "skip";
      skipButton.textContent = "跳过并继续";
      skipButton.disabled = !canSkip;
      const stopButton = document.createElement("button");
      stopButton.type = "button";
      stopButton.dataset.recovery = "stop";
      stopButton.textContent = "停止后续步骤";
      actions.append(retryButton, skipButton, stopButton);
      wrap.append(title, category, detail, actions);
      log.appendChild(wrap);
      log.scrollTop = log.scrollHeight;

      let settled = false;
      const finish = (action) => {
        if (settled) return;
        settled = true;
        wrap.dataset.resolved = action;
        wrap.querySelectorAll("button").forEach((button) => { button.disabled = true; });
        signal?.removeEventListener("abort", cancel);
        resolve(action);
      };
      const cancel = () => finish("stop");
      retryButton.addEventListener("click", () => finish("retry"), { once: true });
      skipButton.addEventListener("click", () => finish("skip"), { once: true });
      stopButton.addEventListener("click", () => finish("stop"), { once: true });
      signal?.addEventListener("abort", cancel, { once: true });
      if (signal?.aborted) cancel();
    });
  }

  function assertCurrentRun(run) {
    assertExecutionActive(run.controller.signal);
    if (activeRun !== run) throw new DOMException("会话已切换", "AbortError");
  }

  function runAgentTool(name, args, run, generationRequestId, onOperationCommitted, accompanimentDraft) {
    assertCurrentRun(run);
    return runGuardedAgentTool(store, engine, name, args, {
      signal: run.controller.signal,
      generationRequestId,
      onOperationCommitted,
      accompanimentDraft,
      onRetry: () => addBubble("system", `只读检查暂时未响应，正在重试：${name}`),
    });
  }

  function createBatchExecutionProgress(plans) {
    const wrap = document.createElement("div");
    wrap.className = "agent-batch-progress";
    const title = document.createElement("strong");
    title.textContent = `批次执行 · 0/${plans.length}`;
    const summary = document.createElement("span");
    summary.className = "agent-batch-progress-summary";
    summary.textContent = "等待执行";
    const list = document.createElement("ol");
    list.className = "agent-batch-progress-list";
    const rows = plans.map((plan, index) => {
      const item = document.createElement("li");
      const description = document.createElement("span");
      description.textContent = `${index + 1}. ${describeAgentAction(plan.name, plan.args, store, plan.midiPreview, plan.accompanimentPreview, plan.chordCopyPreview, plan.sectionEditPreview, plan.chordEditPreview)}`;
      const status = document.createElement("span");
      status.className = "agent-batch-progress-status";
      status.textContent = "等待";
      item.dataset.state = "pending";
      item.append(description, status);
      list.appendChild(item);
      return { item, status };
    });
    wrap.append(title, summary, list);
    log.appendChild(wrap);
    log.scrollTop = log.scrollHeight;

    const labels = {
      pending: "等待",
      running: "执行中",
      completed: "已完成",
      skipped: "已跳过",
      failed: "失败",
      stopped: "已停止",
      cancelled: "已取消",
      stale: "状态过期",
      blocked: "待确认",
    };
    const terminal = new Set(["completed", "skipped", "failed", "stopped", "cancelled", "stale", "blocked"]);

    function refreshSummary(message = "") {
      const completed = rows.filter(({ item }) => terminal.has(item.dataset.state)).length;
      title.textContent = `批次执行 · ${completed}/${plans.length}`;
      summary.textContent = message || (completed === plans.length ? "批次已结束" : "正在执行");
    }

    return {
      setStep(index, state, detail = "") {
        const row = rows[index];
        if (!row) return;
        row.item.dataset.state = state;
        row.status.textContent = labels[state] || state;
        row.status.title = detail;
        refreshSummary();
      },
      finish(message) {
        refreshSummary(message || "批次已结束");
      },
      cancel() {
        for (const { item, status } of rows) {
          if (terminal.has(item.dataset.state)) continue;
          item.dataset.state = "cancelled";
          status.textContent = "已取消";
        }
        refreshSummary("请求已取消，未确认的结果请核对工程");
      },
    };
  }

  function renderAgentAudit(entries) {
    if (!entries.length) return;
    const wrap = document.createElement("div");
    wrap.className = "agent-audit";
    const title = document.createElement("strong");
    title.textContent = `本轮操作 · ${entries.length} 步`;
    const list = document.createElement("ol");
    list.className = "agent-audit-list";
    const actions = document.createElement("div");
    const undoLastButton = document.createElement("button");
    undoLastButton.type = "button";
    undoLastButton.textContent = "撤销最后一步";
    const undoAllButton = document.createElement("button");
    undoAllButton.type = "button";
    undoAllButton.textContent = "全部撤销";
    actions.append(undoLastButton, undoAllButton);
    const state = document.createElement("span");
    state.className = "agent-audit-state";
    state.textContent = "本轮修改可撤销";
    wrap.append(title, list, state, actions);
    log.appendChild(wrap);

    const remaining = entries.slice();
    const views = [];
    const initialSnapshot = entries[0].before;
    let expectedState = { project: entries.at(-1).afterProject || store.project, revision: entries.at(-1).afterRevision, json: entries.at(-1).afterJson };

    function renderList() {
      for (const view of views.splice(0)) { view.dispose(); operationViews.delete(view); }
      list.replaceChildren();
      remaining.forEach((entry, index) => {
        const item = document.createElement("li");
        item.textContent = `${index + 1}. ${entry.description}${entry.status === "partial" ? "（部分完成）" : ""}`;
        if (entry.operation && entry.status === "completed") {
          const view = mountOperationControls(store, entry.operation, () => busy);
          item.append(view.element); views.push(view); operationViews.add(view);
        }
        list.appendChild(item);
      });
      const empty = remaining.length === 0;
      const unsafe = entries.some(entry => entry.restorable === false) || !matchesExecutionState(store, expectedState);
      undoLastButton.disabled = empty || unsafe;
      undoAllButton.disabled = empty || unsafe;
      if (empty) state.textContent = "本轮修改已全部撤销";
      else if (unsafe) state.textContent = entries.some(entry => entry.operation)
        ? "整批快照撤销不可用；可使用可用的“撤销此结果”入口。"
        : "含异步写入、未确认的部分结果或其他修改，不能用整份快照撤销；请检查工程历史";
    }

    function invalidate() {
      undoLastButton.disabled = true;
      undoAllButton.disabled = true;
      state.textContent = "工程已发生其他修改，本次审计已失效";
    }

    function canRestore() {
      if (busy || store.projectImportActive || store.historyGroupDepth > 0 || entries.some(entry => entry.restorable === false) || !matchesExecutionState(store, expectedState)) {
        invalidate();
        return false;
      }
      return true;
    }

    undoLastButton.addEventListener("click", () => {
      if (!canRestore()) return;
      const entry = remaining.pop();
      try {
        store.restoreProjectSnapshot(entry.before);
        expectedState = captureExecutionState(store);
        renderList();
      } catch (error) {
        remaining.push(entry);
        state.textContent = `撤销失败：${error.message}`;
      }
    });

    undoAllButton.addEventListener("click", () => {
      if (!canRestore()) return;
      try {
        store.restoreProjectSnapshot(initialSnapshot);
        expectedState = captureExecutionState(store);
        remaining.length = 0;
        renderList();
      } catch (error) {
        state.textContent = `全部撤销失败：${error.message}`;
      }
    });
    renderList();
    log.scrollTop = log.scrollHeight;
  }

  sendButton?.addEventListener("click", (event) => {
    if (!busy) return;
    event.preventDefault();
    activeRun?.controller.abort();
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text || busy) return;
    input.value = "";
    addBubble("user", text);
    rememberPreference(text);
    messages.push({ role: "user", content: text });

    setBusy(true);
    const run = { controller: new AbortController(), messages, auditEntries: [], preparedDrafts: new Set() };
    activeRun = run;
    try {
      await chatRound(run);
    } catch (err) {
      if (activeRun !== run) return;
      settlePendingToolCalls(run.messages, err.message || "当前请求已停止，请重新读取工程确认结果");
      if (run.controller.signal.aborted || err?.name === "AbortError") {
        run.batchProgress?.cancel();
        addBubble("system", "已取消当前助手请求");
      } else if (err.code === "TEXT_NOT_CONFIGURED" && openTextSettings) {
        if (run.messages.at(-1)?.role === "user" && run.messages.at(-1)?.content === text) run.messages.pop();
        const bubble = addBubble("system", "文本助手尚未配置。");
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = "配置文本助手";
        button.addEventListener("click", openTextSettings);
        bubble.append(document.createElement("br"), button);
        log.scrollTop = log.scrollHeight;
      } else {
        addBubble("system", "错误：" + err.message);
      }
    } finally {
      for (const dispose of run.preparedDrafts) dispose(); run.preparedDrafts.clear();
      if (activeRun === run) {
        renderAgentAudit(run.auditEntries);
        activeRun = null;
        setBusy(false);
      }
    }
  });

  async function chatRound(run, depth = 0) {
    assertCurrentRun(run);
    const messages = run.messages;
    if (depth > 6) {
      addBubble("system", "工具调用轮次过多，已停止。");
      return;
    }

    const requestState = captureExecutionState(store);
    const resp = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: run.controller.signal,
      body: JSON.stringify({
        messages,
        projectState: store.getPublicState(),
        projectRevision: requestState.revision,
      }),
    });
    const data = await resp.json();
    assertCurrentRun(run);
    if (!resp.ok) throw Object.assign(new Error(data.error || "对话失败"), { code: data.code });

    const choice = data.choices?.[0]?.message;
    if (!choice) throw new Error("空响应");

    const toolCalls = validateAgentToolCalls(choice.tool_calls ?? []);
    messages.push(choice);
    if (!toolCalls.length) {
      if (choice.content) addBubble("assistant", choice.content);
      return;
    }

    if (choice.content) addBubble("assistant", choice.content);

    if (!matchesExecutionState(store, requestState) && choice.tool_calls?.length) {
      addBubble("system", "工程状态已变化，已停止旧计划；助手将重新读取当前工程。");
      for (const call of toolCalls) {
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: JSON.stringify({ staleState: true, retryRequired: true, reason: "工程在助手思考期间发生变化" }),
        });
      }
      await chatRound(run, depth + 1);
      return;
    }

    let plannedCalls;
    try {
      plannedCalls = buildAgentToolPlans(store, toolCalls);
    } catch (error) {
      addBubble("system", `计划未执行：${error.message}`);
      for (const call of toolCalls) messages.push({
        role: "tool", tool_call_id: call.id,
        content: JSON.stringify({ error: error.message, code: error.code || "invalid-plan", executed: false, candidates: error.candidates || [] }),
      });
      await chatRound(run, depth + 1);
      return;
    }
    const planState = captureExecutionState(store);
    const needsPlanConfirmation = plannedCalls.some((plan) => plan.mutates);
    const approved = needsPlanConfirmation
      ? await requestPlanConfirmation(plannedCalls, run.controller.signal, store, run.preparedDrafts)
      : true;
    assertCurrentRun(run);
    const batchProgress = createBatchExecutionProgress(plannedCalls);
    run.batchProgress = batchProgress;
    let executionState = planState;
    let staleExecution = !matchesExecutionState(store, planState);
    let stopExecution = false;
    const verifiedFileResults = new Map();

    for (const [index, plan] of plannedCalls.entries()) {
      const { call, name, risk } = plan;
      let args = plan.args, dependencyError;
      let operation;
      const recordOperation = receipt => { operation = captureOperation(run, receipt); };
      try { args = bindAgentFileResult(store, plan, verifiedFileResults); }
      catch (error) { dependencyError = error; }
      const generationRequestId = (name === "generate_music") ? crypto.randomUUID() : undefined;
      const actionLabel = AGENT_ACTION_LABELS[name] || name;
      const actionDescription = plan.auditionVariant ? `草稿 ${plan.auditionVariant} · ${describeAgentAction(name, args, store, plan.midiPreview, plan.accompanimentPreview)}` : name === "edit_chord_track" ? describeAgentAction(name, args, store, null, null, null, null, plan.chordEditPreview) : describeAgentAction(name, args);
      let result;
      const beforeSnapshot = plan.mutates ? store.getProjectSnapshot() : null;
      const beforeState = captureExecutionState(store);
      let restorable = supportsSnapshotAudit(name);
      if (!approved) {
        result = { cancelled: true, reason: "用户取消了整组执行计划" };
      } else if (stopExecution) {
        result = { cancelled: true, stopped: true, reason: "前一步未完成或已停止，后续步骤未执行" };
      } else if (staleExecution || !matchesExecutionState(store, executionState)) {
        staleExecution = true;
        result = { staleState: true, retryRequired: true, reason: "工程状态在计划确认后发生变化" };
      } else if (dependencyError) {
        stopExecution = true;
        result = { error: dependencyError.message, code: dependencyError.code };
      } else {
        try {
          addBubble("system", `正在${actionDescription}…`);
          batchProgress.setStep(index, "running");
          const executionArgs = risk ? { ...args, confirmed: true } : args;
          result = await runAgentTool(name, executionArgs, run, generationRequestId, recordOperation, plan.accompanimentDraft);
          assertCurrentRun(run);
          if (result?.executionConflict) staleExecution = true;
          else executionState = captureExecutionState(store);
        } catch (err) {
          assertCurrentRun(run);
          if (err?.code === "stale-execution") {
            staleExecution = true;
            restorable = false;
            result = { staleState: true, retryRequired: true, code: err.code, reason: err.message };
          } else {
            const failure = classifyAgentError(err);
            const failedState = captureExecutionState(store);
            const unchanged = matchesExecutionState(store, beforeState);
            restorable = restorable && unchanged;
            if (!unchanged) failure.suggestion = "失败期间工程已发生变化，可能含部分结果或其他编辑。为避免重复执行，请先检查工程；此步不能直接重试或继续。";
            const recovery = await requestFailureRecovery(plan, failure, run.controller.signal, { canRetry: unchanged, canSkip: unchanged });
            assertCurrentRun(run);
            if (!matchesExecutionState(store, failedState)) {
              staleExecution = true;
              result = { staleState: true, retryRequired: true, reason: "工程在失败恢复等待期间发生变化" };
            } else if (recovery === "retry" && unchanged) {
              try {
                const executionArgs = risk ? { ...args, confirmed: true } : args;
                result = await runAgentTool(name, executionArgs, run, generationRequestId, recordOperation, plan.accompanimentDraft);
                assertCurrentRun(run);
                if (result?.executionConflict) staleExecution = true;
                else executionState = captureExecutionState(store);
              } catch (retryError) {
                assertCurrentRun(run);
                restorable = restorable && matchesExecutionState(store, beforeState);
                if (retryError?.code === "stale-execution") {
                  staleExecution = true;
                  result = { staleState: true, retryRequired: true, code: retryError.code, reason: retryError.message };
                } else {
                  stopExecution = true;
                  result = {
                    error: retryError.message,
                    failure: classifyAgentError(retryError),
                    retryFailed: true,
                  };
                }
              }
            } else if (recovery === "skip" && unchanged) {
              result = { error: err.message, failure, skipped: true };
            } else {
              stopExecution = true;
              result = { cancelled: true, stopped: true, failure, reason: "用户停止了后续步骤" };
            }
          }
        }
      }
      if (plan.mutates && beforeSnapshot && !result?.error && !result?.cancelled && !result?.staleState && !result?.confirmationRequired) {
        const outcomeResult = result?.executionConflict ? { ...result } : result;
        if (result?.executionConflict) { delete outcomeResult.executionConflict; delete outcomeResult.reason; }
        const verification = verifyAgentMutation(store, name, args, outcomeResult, beforeSnapshot);
        result = Array.isArray(result) ? { items: result, verification }
          : typeof result === "object" ? { ...result, verification } : { value: result, verification };
        if (!verification.verified) {
          stopExecution = true;
          result = { ...result, error: `执行后校验未通过：${verification.reason}`, code: "verification-failed" };
        }
        addBubble(
          "system",
          verification.verified
            ? `已验证：${verification.reason}${name === "transform_midi_notes" ? `；实际变更 ${result.changed} 个 MIDI 音符` : ""}`
            : `执行后校验未通过：${verification.reason}`,
        );
      }
      if (result?.error && !result.skipped) stopExecution = true;
      if (plan.auditionVariant && result?.verification?.verified === true) result = { ...result, auditionChoice: { variant: plan.auditionVariant, parameters: structuredClone(args) } };
      if (result?.verification?.verified === true) {
        const ids = (name === "generate_music") ? result.addedFiles.map(file => file.id)
          : name === "render_clip_with_plugins" ? [result.fileId] : null;
        if (ids) verifiedFileResults.set(call.id, store.project.files.filter(file => ids.includes(file.id)).map(file => file.id));
      }
      if (result?.confirmationRequired) stopExecution = true;
      if (name === "generate_image" && result?.imageDataUri && result?.verification?.verified !== false) renderAgentImageResult(result);
      if ((name === "generate_music") && result?.tracks?.length && result?.verification?.verified !== false) renderAgentMusicResult(result);
      if (name === "create_accompaniment" && result?.verification?.verified === true && result.warnings?.length) addBubble("system", result.warnings.join("；"));
      if ((name === "generate_lrc" || name === "align_lrc") && result?.lrc) renderAgentLrcResult(result);
      if (result?.error) {
        const suffix = result.failure ? ` · ${result.failure.label}` : "";
        if (result.skipped) addBubble("system", `已跳过：${result.error}${suffix}`);
        else addBubble("system", `执行失败：${result.error}${suffix}`);
      }
      else if (result?.staleState) addBubble("system", "已停止：工程状态发生变化，请重新确认计划");
      else if (result?.stopped) addBubble("system", "已停止：后续步骤不会继续执行");
      else if (result?.cancelled) addBubble("system", "已取消当前步骤；已完成或部分写入的结果请核对工程");
      else if (result?.confirmationRequired) addBubble("system", "已拦截：该操作需要确认");
      else if (result?.executionConflict) addBubble("system", "本步结果已保留；工程状态需要重新确认，后续旧计划停止执行");
      else addBubble("system", `已完成：${actionLabel}`);
      if (result?.error) batchProgress.setStep(index, result.skipped ? "skipped" : "failed", result.failure?.label || result.error);
      else if (result?.staleState) batchProgress.setStep(index, "stale");
      else if (result?.stopped) batchProgress.setStep(index, "stopped");
      else if (result?.cancelled) batchProgress.setStep(index, "cancelled");
      else if (result?.confirmationRequired) batchProgress.setStep(index, "blocked");
      else batchProgress.setStep(index, "completed");
      if (plan.mutates && beforeSnapshot) {
        const changedProject = JSON.stringify(beforeSnapshot) !== JSON.stringify(store.project);
        if (changedProject) {
          const previous = run.auditEntries.at(-1);
          if (previous && (previous.afterRevision !== beforeState.revision || previous.afterJson !== beforeState.json)) restorable = false;
          run.auditEntries.push({
            name,
            description: actionDescription,
            args: structuredClone(args),
            before: beforeSnapshot,
            afterRevision: store.getRevision(),
            afterJson: JSON.stringify(store.project),
            afterProject: store.project,
            restorable,
            operation: result?.verification?.verified === true ? operation : null,
            status: result?.error || result?.cancelled || result?.staleState || result?.verification?.verified === false ? "partial" : "completed",
          });
        }
      }
      const toolMessageResult = (name === "generate_music")
        ? {
            ok: Array.isArray(result?.tracks) && result.tracks.length > 0,
            addedFiles: result?.addedFiles || [],
            tracks: result?.tracks || [],
            message: result?.tracks?.length
              ? `已生成 ${result.tracks.length} 首歌曲，全部已加入素材区，并已返回每首歌词。`
              : "音乐生成失败。",
            ...(result?.error ? { error: result.error } : {}),
          }
        : name === "generate_image"
        ? {
            ok: Boolean(result?.imageDataUri),
            prompt: result?.prompt || args.prompt || "",
            message: result?.imageDataUri ? "图片已生成并显示在助手对话区。" : "图片生成失败。",
            ...(result?.error ? { error: result.error } : {}),
          }
        : name === "generate_lrc"
          ? {
              ok: Boolean(result?.lrc),
              fileName: result?.fileName || "chatdaw-lyrics.lrc",
              lrc: result?.lrc || "",
              message: result?.lrc ? "LRC 歌词已生成并显示在助手对话区。" : "LRC 歌词生成失败。",
              ...(result?.error ? { error: result.error } : {}),
            }
        : name === "align_lrc"
          ? {
              ok: Boolean(result?.lrc),
              fileName: result?.fileName || "chatdaw-aligned-lyrics.lrc",
              lrc: result?.lrc || "",
              message: result?.lrc ? "LRC 歌词已按当前音频完成精准打轴，并显示在助手对话区。" : "LRC 精准打轴失败。",
              ...(result?.error ? { error: result.error } : {}),
            }
        : result;
      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify(attachToolOutcome(toolMessageResult, result)),
      });
    }

    batchProgress.finish(
      !approved ? "已取消整组计划"
        : staleExecution ? "工程状态已变化，批次已停止"
          : stopExecution ? "已停止后续步骤"
            : "批次已结束",
    );

    await chatRound(run, depth + 1);
  }
}
