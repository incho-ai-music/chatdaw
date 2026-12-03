import {
  copySelectedClip,
  deleteSelectedClips,
  deleteTimeSelection,
  deleteTrack,
  deleteSelectedMidiNotes,
  copySelectedMidiNotes,
  pasteMidiNotes,
  selectMidiNotes,
  updateMidiNotes,
  resizeMidiNotes,
  duplicateMidiRegion,
  deleteMidiRegion,
  duplicateSelectedClip,
  pasteClip,
  selectTrack,
  splitClip,
  toggleTrackMute,
  toggleTrackSolo,
} from "../editing/commands.js";
import { notifyError } from "../ui/notify.js";
import { getMidiEditorNotes } from "../midi/editor-model.js";

export function initShortcuts(store, engine) {
  let clipClipboard = null;
  let midiClipboard = null;

  window.addEventListener("keydown", (e) => {
    if (shouldIgnoreShortcut(e)) return;

    const key = e.key;
    const mod = e.metaKey || e.ctrlKey;

    if (key === " " && !mod) {
      e.preventDefault();
      const result = engine.toggle();
      result?.catch?.((err) => notifyError(`播放失败：${err.message}`));
      return;
    }

    if ((key === "Backspace" || key === "Delete") && !mod) {
      e.preventDefault();
      if (store.project.timeSelection?.enabled) {
        deleteTimeSelection(store, engine, store.project.timeSelection);
        return;
      }
      deleteSelection(store);
      return;
    }

    if (mod && key.toLowerCase() === "z") {
      e.preventDefault();
      if (e.shiftKey) store.redo();
      else store.undo();
      return;
    }

    if (mod && key.toLowerCase() === "y") {
      e.preventDefault();
      store.redo();
      return;
    }

    if (mod && key.toLowerCase() === "s") {
      e.preventDefault();
      store.persistMeta();
      return;
    }

    if (mod && key.toLowerCase() === "c") {
      e.preventDefault();
      const midiTrack = selectedMidiTrack(store);
      if (midiTrack?.selectedMidiNoteIds?.length) {
        midiClipboard = copySelectedMidiNotes(store, { trackId: midiTrack.id });
        return;
      }
      clipClipboard = copySelectedClip(store);
      return;
    }

    if (mod && key.toLowerCase() === "v") {
      e.preventDefault();
      const midiTrack = selectedMidiTrack(store);
      if (midiTrack && midiClipboard) {
        pasteMidiNotes(store, { trackId: midiTrack.id, clipboard: midiClipboard, atBeat: engine.getPlayheadBeat() });
        return;
      }
      if (clipClipboard) pasteClip(store, engine, clipClipboard);
      return;
    }

    if (mod && key.toLowerCase() === "d") {
      e.preventDefault();
      const midiTrack = selectedMidiTrack(store);
      if (midiTrack?.selectedMidiNoteIds?.length) {
        const clipboard = copySelectedMidiNotes(store, { trackId: midiTrack.id });
        if (clipboard) {
          const endBeat = Math.max(...clipboard.notes.map(note => note.startBeat + note.durationBeats));
          pasteMidiNotes(store, { trackId: midiTrack.id, clipboard, atBeat: Math.max(clipboard.anchorBeat + (Number(store.project.gridDivision) || 0.25), endBeat) });
        }
        return;
      }
      if (midiTrack?.selectedMidiRegionId && !midiTrack.selectedMidiNoteIds?.length) {
        duplicateMidiRegion(store, { trackId: midiTrack.id, regionId: midiTrack.selectedMidiRegionId });
        return;
      }
      try {
        duplicateSelectedClip(store, engine);
      } catch {
        /* no selected clip */
      }
      return;
    }

    const zoomInKey = key === "=" || key === "+" || e.code === "Equal";
    const zoomOutKey = key === "-" || key === "_" || e.code === "Minus";

    if (mod && zoomInKey) {
      e.preventDefault();
      requestZoom(e.altKey ? "vertical" : "horizontal", 1, e);
      return;
    }

    if (mod && zoomOutKey) {
      e.preventDefault();
      requestZoom(e.altKey ? "vertical" : "horizontal", -1, e);
      return;
    }

    if (mod && (key === "ArrowUp" || key === "ArrowDown")) {
      e.preventDefault();
      requestZoom("vertical", key === "ArrowUp" ? 1 : -1, e);
      return;
    }

    if (mod && key === "0") {
      e.preventDefault();
      window.dispatchEvent(new CustomEvent("chatdaw:zoom", { detail: { reset: true, scope: midiEditorFocused() ? "midi" : "timeline" } }));
      return;
    }

    if (!mod && key.toLowerCase() === "z" && midiEditorFocused()) {
      e.preventDefault();
      window.dispatchEvent(new CustomEvent("chatdaw:midi-fit"));
      return;
    }

    if (key === "Escape") {
      e.preventDefault();
      const midiTrack = selectedMidiTrack(store);
      if (midiTrack?.selectedMidiNoteIds?.length) midiTrack.selectedMidiNoteIds = [];
      store.project.selectedClipId = null;
      store.project.selectedClipIds = [];
      store.project.timeSelection = {
        ...(store.project.timeSelection || { startBeat: 0, endBeat: 4, scope: "all", trackId: null }),
        enabled: false,
      };
      store.emit({ history: false });
      return;
    }

    if (key === "Home" || key === "Enter") {
      e.preventDefault();
      engine.setPlayheadBeat(0);
      return;
    }

    if (key === "End") {
      e.preventDefault();
      const lastBeat = store.project.tracks.reduce((max, track) => {
        const trackEnd = (track.clips || []).reduce((end, clip) => Math.max(end, clip.startBeat + engine.secToBeats(clip.durationSec)), 0);
        const midiEnd = Math.max(0, ...(track.midiNotes || []).map(note => note.startBeat + note.durationBeats), ...(track.midiRegions || []).map(region => region.startBeat + region.durationBeats));
        return Math.max(max, trackEnd, midiEnd);
      }, 0);
      engine.setPlayheadBeat(Math.max(0, lastBeat));
      return;
    }

    if (mod && key.toLowerCase() === "a") {
      e.preventDefault();
      const midiTrack = selectedMidiTrack(store);
      if (midiTrack) {
        const notes = getMidiEditorNotes(midiTrack);
        selectMidiNotes(store, { trackId: midiTrack.id, noteIds: notes.map((note) => note.id) });
        return;
      }
      const ids = store.project.tracks.flatMap((track) => (track.clips || []).map((clip) => clip.id));
      store.project.selectedClipIds = ids;
      store.project.selectedClipId = ids[0] || null;
      store.emit({ history: false });
      return;
    }

    if (!mod && key.toLowerCase() === "l") {
      e.preventDefault();
      if (store.project.timeSelection?.enabled) {
        const { startBeat, endBeat } = store.project.timeSelection;
        store.project.loop = { startBeat, endBeat, enabled: true };
        store.emit();
        return;
      }
      const selected = (store.project.selectedClipIds || []).map((id) => store.findClip(id)).filter(Boolean);
      const clips = selected.length ? selected : store.project.selectedClipId ? [store.findClip(store.project.selectedClipId)] : [];
      if (clips.length) {
        const startBeat = Math.min(...clips.map(({ clip }) => clip.startBeat));
        const endBeat = Math.max(...clips.map(({ clip }) => clip.startBeat + engine.secToBeats(clip.durationSec)));
        store.project.loop = { startBeat, endBeat: Math.max(startBeat + snapStep(store), endBeat), enabled: true };
      } else {
        store.project.loop = { ...(store.project.loop || { startBeat: 0, endBeat: 16 }), enabled: !store.project.loop?.enabled };
      }
      store.emit();
      return;
    }

    if (!mod && key.toLowerCase() === "m") {
      e.preventDefault();
      const trackId = currentTrackId(store);
      if (trackId) toggleTrackMute(store, trackId);
      return;
    }

    if (!mod && key.toLowerCase() === "s") {
      e.preventDefault();
      const trackId = currentTrackId(store);
      if (trackId) toggleTrackSolo(store, trackId);
      return;
    }

    if (!mod && key.toLowerCase() === "b") {
      e.preventDefault();
      const clipId = store.project.selectedClipId;
      if (!clipId) return;
      try {
        splitClip(store, engine, { clipId, atBeat: engine.getPlayheadBeat() });
      } catch {
        /* split point outside clip */
      }
      return;
    }

    if (!mod && key.toLowerCase() === "c") {
      e.preventDefault();
      store.project.loop = {
        ...(store.project.loop || { startBeat: 0, endBeat: 16 }),
        enabled: !store.project.loop?.enabled,
      };
      store.emit();
      return;
    }

    if (!mod && (key === "ArrowLeft" || key === "ArrowRight")) {
      e.preventDefault();
      const direction = key === "ArrowRight" ? 1 : -1;
      const midiTrack = selectedMidiTrack(store);
      if (midiEditorFocused() && midiTrack?.selectedMidiNoteIds?.length) {
        if (e.shiftKey) resizeMidiNotes(store, { trackId: midiTrack.id, deltaBeats: direction * snapStep(store) });
        else updateMidiNotes(store, { trackId: midiTrack.id, deltaBeat: direction * snapStep(store) });
        return;
      }
      const step = e.shiftKey ? barLength(store) : snapStep(store);
      const next = Math.max(0, engine.getPlayheadBeat() + direction * step);
      engine.setPlayheadBeat(next);
    }

    if (!mod && (key === "ArrowUp" || key === "ArrowDown")) {
      e.preventDefault();
      const midiTrack = selectedMidiTrack(store);
      if (midiEditorFocused() && midiTrack?.selectedMidiNoteIds?.length) {
        updateMidiNotes(store, { trackId: midiTrack.id, deltaPitch: (key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 12 : 1) });
        return;
      }
      const tracks = store.project.tracks;
      const current = currentTrackId(store);
      const index = Math.max(0, tracks.findIndex((track) => track.id === current));
      const next = tracks[Math.max(0, Math.min(tracks.length - 1, index + (key === "ArrowDown" ? 1 : -1)))];
      if (next) selectTrack(store, next.id);
    }
  });
}

function requestZoom(axis, direction, event) {
  window.dispatchEvent(new CustomEvent("chatdaw:zoom", {
    detail: {
      direction,
      vertical: axis === "vertical",
      clientX: event?.clientX,
      scope: midiEditorFocused() ? "midi" : "timeline",
    },
  }));
}

function midiEditorFocused() {
  const panel = document.getElementById("piano-roll-panel");
  if (!panel || panel.hidden) return false;
  return panel.contains(document.activeElement) || panel.matches?.(":hover");
}

function deleteSelection(store) {
  const midiTrack = selectedMidiTrack(store);
  if (midiTrack?.selectedMidiNoteIds?.length) {
    deleteSelectedMidiNotes(store, { trackId: midiTrack.id });
    return;
  }
  if (midiTrack?.selectedMidiRegionId) {
    deleteMidiRegion(store, { trackId: midiTrack.id, regionId: midiTrack.selectedMidiRegionId });
    return;
  }
  const clipIds = store.project.selectedClipIds || [];
  if (clipIds.length || store.project.selectedClipId) {
    deleteSelectedClips(store);
    return;
  }

  const trackId = currentTrackId(store);
  if (!trackId) return;
  const track = store.project.tracks.find((t) => t.id === trackId);
  if (!track) return;
  const force = !track.clips.length || window.confirm(`删除音轨「${track.name}」及其中所有片段？`);
  if (!force) return;
  deleteTrack(store, trackId, { force });
}

function selectedMidiTrack(store) {
  return store.project.tracks.find((track) => track.id === store.project.selectedTrackId && track.kind === "midi") || null;
}

function currentTrackId(store) {
  const selectedClip = store.project.selectedClipId
    ? store.findClip(store.project.selectedClipId)
    : null;
  return selectedClip?.track.id || store.project.selectedTrackId || store.project.tracks[0]?.id || null;
}

function snapStep(store) {
  return store.project.snap ? 0.25 : 0.1;
}

function barLength(store) {
  return Number(store.project.timeSignature?.[0]) || 4;
}

function shouldIgnoreShortcut(e) {
  if (e.defaultPrevented || e.isComposing) return true;
  if (e.metaKey && ["q", "w"].includes(e.key.toLowerCase())) return true;
  const target = e.target;
  if (!target) return false;
  if (target.closest?.("[data-shortcuts-off]")) return true;
  const tag = target.tagName?.toLowerCase();
  const midiCanvasControl = target.matches?.("[data-midi-note-id], [data-midi-velocity-id], [data-midi-event-id]");
  return (
    target.isContentEditable ||
    tag === "input" ||
    tag === "textarea" ||
    tag === "select" ||
    (tag === "button" && !midiCanvasControl)
  );
}
