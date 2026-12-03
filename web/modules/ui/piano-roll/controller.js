import {
  addMidiNote,
  selectMidiNotes,
  selectMidiNotesInRange,
  copySelectedMidiNotes,
  pasteMidiNotes,
  updateMidiNotes,
  resizeMidiNotes,
  snapBeat,
  deleteSelectedMidiNotes,
  setMidiEvent,
  deleteMidiEvent,
  quantizeMidiNotes,
  transformMidiNotes,
  adjustMidiVelocities,
  setMidiTakeMode,
  toggleMidiTakeMute,
  mergeMidiTakes,
  renameMidiTake,
  toggleMidiTakeHidden,
  deleteMidiTake,
  setMidiInstrument,
  setMidiVoice,
  clearMidiNotes,
} from "../../editing/commands.js";
import { notifyError, notifyInfo, notifySuccess } from "../notify.js";
import { getMidiEditorNotes } from "../../midi/editor-model.js";

export function bindPianoRoll({ store, engine, panel: pianoRollPanel, view, midiOutput, auditionMidiNote, snapBeatForPointer, onOpenInstrument }) {
  const lifetime = new AbortController();
  const { render: renderPianoRoll, setView: setPianoView, zoom: zoomPianoRoll } = view;
  let midiNoteDrag = null;
  let midiMarquee = null;
  let midiEventDrag = null;
  let midiPlayheadDrag = null;
  let midiEmptyClickTimer = 0;
  const listen = (target, type, handler, options = {}) => {
    const settings = typeof options === "boolean" ? { capture: options } : options;
    target.addEventListener(type, handler, { ...settings, signal: lifetime.signal });
  };

  function cancelGesture() {
    clearTimeout(midiEmptyClickTimer);
    if (midiPlayheadDrag) {
      const { surface, pointerId } = midiPlayheadDrag;
      if (surface.hasPointerCapture?.(pointerId)) surface.releasePointerCapture(pointerId);
    }
    const hadPreview = Boolean(midiNoteDrag || midiMarquee || midiEventDrag);
    midiNoteDrag = midiMarquee = midiEventDrag = midiPlayheadDrag = null;
    if (hadPreview) renderPianoRoll(store.project.tracks.find(track => track.id === store.project.selectedTrackId));
  }
  listen(window, "pointercancel", cancelGesture);
  listen(window, "blur", cancelGesture);
  listen(window, "keydown", event => { if (event.key === "Escape") cancelGesture(); });

  function gestureScope(track) {
    const grid = pianoRollPanel.querySelector(".piano-roll-grid");
    return { project: store.project, track, regionId: track.selectedMidiRegionId, takeId: track.selectedTakeId,
      region: JSON.stringify(track.midiRegions?.find(region => region.id === track.selectedMidiRegionId)),
      take: JSON.stringify(track.takes?.find(take => take.id === track.selectedTakeId)),
      scrollLeft: grid?.scrollLeft, scrollTop: grid?.scrollTop,
      notes: JSON.stringify(track.midiNotes), events: JSON.stringify(track.midiEvents), selected: JSON.stringify(track.selectedMidiNoteIds),
      revision: store.getRevision(), view: JSON.stringify(track.midiEditorView) };
  }

  function gestureCurrent(state, force = false) {
    const scope = state?.scope;
    if (!scope) return true;
    const track = store.project.tracks.find(item => item.id === scope.track.id);
    const grid = pianoRollPanel.querySelector(".piano-roll-grid");
    if (store.project !== scope.project || track !== scope.track || track.kind !== "midi" || store.project.selectedTrackId !== track.id
      || track.selectedMidiRegionId !== scope.regionId || track.selectedTakeId !== scope.takeId || JSON.stringify(track.midiEditorView) !== scope.view
      || JSON.stringify(track.midiRegions?.find(region => region.id === track.selectedMidiRegionId)) !== scope.region
      || JSON.stringify(track.takes?.find(take => take.id === track.selectedTakeId)) !== scope.take
      || grid?.scrollLeft !== scope.scrollLeft || grid?.scrollTop !== scope.scrollTop) return false;
    return !force && store.getRevision() === scope.revision || (JSON.stringify(track.midiNotes) === scope.notes && JSON.stringify(track.midiEvents) === scope.events && JSON.stringify(track.selectedMidiNoteIds) === scope.selected);
  }

  function guardGesture(force = false) {
    const state = midiNoteDrag || midiEventDrag || midiMarquee || midiPlayheadDrag;
    if (gestureCurrent(state, force)) return true;
    cancelGesture();
    notifyInfo("编辑对象已变化，已取消旧拖拽，保留当前修改", 3500);
    return false;
  }

  function transformTarget(track) {
    if (pianoRollPanel.querySelector("[data-midi-edit-scope]")?.value === "track") return { trackId: track.id, scope: "track" };
    const visible = getMidiEditorNotes(track);
    const selected = visible.filter(note => (track.selectedMidiNoteIds || []).includes(note.id));
    return { trackId: track.id, scope: "selection", noteIds: (selected.length ? selected : visible).map(note => note.id) };
  }

  function resizeDelta(state, dx) {
    const delta = dx / state.beatWidth;
    const grid = Number(store.project.gridDivision) || 0.25;
    return store.project.snap ? Math.round(delta / grid) * grid : delta;
  }

  function keepVisibleSelection(track) {
    const ids = new Set(getMidiEditorNotes(track).map(note => note.id));
    track.selectedMidiNoteIds = (track.selectedMidiNoteIds || []).filter(id => ids.has(id));
  }

  function midiGridPosition(surface, clientX, clientY) {
    const rect = surface.getBoundingClientRect();
    const keyWidth = Number(surface.dataset.keyWidth) || 46;
    const beatWidth = Number(surface.dataset.beatWidth) || 48;
    const rowHeight = Number(surface.dataset.rowHeight) || 20;
    const maxPitch = Number(surface.dataset.maxPitch) || 72;
    const rulerHeight = Number(surface.dataset.rulerHeight) || 0;
    return {
      x: clientX - rect.left,
      y: clientY - rect.top,
      beat: Math.max(0, (clientX - rect.left - keyWidth) / beatWidth),
      pitch: Math.max(0, Math.min(127, maxPitch - Math.floor((clientY - rect.top - rulerHeight) / rowHeight))),
      keyWidth,
      beatWidth,
      rowHeight,
      maxPitch,
      rulerHeight,
    };
  }

  function setMidiPlayheadFromClientX(surface, clientX, event) {
    const rect = surface.getBoundingClientRect();
    const keyWidth = Number(surface.dataset.keyWidth) || 46;
    const beatWidth = Number(surface.dataset.beatWidth) || 48;
    const beat = Math.max(0, (clientX - rect.left - keyWidth) / beatWidth);
    engine.setPlayheadBeat(snapBeatForPointer(beat, event));
  }

  listen(pianoRollPanel, "scroll", (event) => {
    if (!event.target.matches?.(".piano-roll-grid")) return;
    view.onScroll();
  }, true);

  listen(pianoRollPanel, "wheel", (event) => {
    if (!event.metaKey && !event.ctrlKey) return;
    const track = store.project.tracks.find((item) => item.id === store.project.selectedTrackId && item.kind === "midi");
    if (!track) return;
    cancelGesture();
    event.preventDefault();
    const magnitude = Math.min(24, Math.abs(Number(event.deltaY) || 0));
    if (!magnitude) return;
    const direction = event.deltaY < 0 ? 1 : -1;
    const factor = Math.exp(direction * magnitude * 0.0015);
    const view = track.midiEditorView || { beatWidth: 48, rowHeight: 20, colorMode: "pitch" };
    setPianoView(track, {
      ...view,
      beatWidth: event.altKey || event.shiftKey ? view.beatWidth : view.beatWidth * factor,
      rowHeight: event.altKey || event.shiftKey ? view.rowHeight * factor : view.rowHeight,
    }, { anchorClientX: event.clientX });
  }, { passive: false });

  listen(pianoRollPanel, "pointerdown", (event) => {
    clearTimeout(midiEmptyClickTimer);
    const surface = event.target.closest("[data-midi-grid]")
      || (event.target.closest("[data-midi-ruler]") ? pianoRollPanel.querySelector("[data-midi-grid]") : null);
    const noteButton = event.target.closest("[data-midi-note-id]");
    const velocityBar = event.target.closest("[data-midi-velocity-id]");
    const eventPoint = event.target.closest("[data-midi-event-id]");
    const midiRuler = event.target.closest("[data-midi-ruler]");
    const track = store.project.tracks.find((item) => item.id === store.project.selectedTrackId && item.kind === "midi");
    if (!track || event.button !== 0 || event.isPrimary === false) return;
    view.onScroll();

    if (midiRuler && surface) {
      midiPlayheadDrag = { surface, pointerId: event.pointerId, scope: gestureScope(track) };
      surface.setPointerCapture?.(event.pointerId);
      setMidiPlayheadFromClientX(surface, event.clientX, event);
      event.preventDefault();
      return;
    }

    if (eventPoint) {
      const lane = eventPoint.closest("[data-midi-event-lane]");
      const midiEvent = (track.midiEvents || []).find((item) => item.id === eventPoint.dataset.midiEventId);
      if (!lane || !midiEvent) return;
      track.selectedMidiEventId = midiEvent.id;
      store.emit({ history: false });
      midiEventDrag = { trackId: track.id, scope: gestureScope(track), event: structuredClone(midiEvent), startX: event.clientX, startY: event.clientY, beatWidth: Number(lane.dataset.beatWidth) || 48, min: Number(lane.dataset.min), max: Number(lane.dataset.max) };
      event.preventDefault();
      return;
    }

    if (velocityBar) {
      const noteId = velocityBar.dataset.midiVelocityId;
      if (!(track.selectedMidiNoteIds || []).includes(noteId)) selectMidiNotes(store, { trackId: track.id, noteIds: [noteId] });
      const selectedIds = [...(track.selectedMidiNoteIds || [])];
      midiNoteDrag = {
        mode: "velocity",
        trackId: track.id,
        scope: gestureScope(track),
        startX: event.clientX,
        startY: event.clientY,
        uniform: event.altKey,
        selectedIds,
        originals: new Map(track.midiNotes.filter((note) => selectedIds.includes(note.id)).map((note) => [note.id, structuredClone(note)])),
      };
      event.preventDefault();
      return;
    }

    if (noteButton && surface) {
      const noteId = noteButton.dataset.midiNoteId;
      const additive = event.metaKey || event.ctrlKey || event.shiftKey;
      const alreadySelected = (track.selectedMidiNoteIds || []).includes(noteId);
      if (additive || !alreadySelected) selectMidiNotes(store, { trackId: track.id, noteIds: [noteId], additive, toggle: additive });
      let selectedIds = [...(track.selectedMidiNoteIds || [])];
      const position = midiGridPosition(surface, event.clientX, event.clientY);
      const auditionedNote = track.midiNotes.find((note) => note.id === selectedIds[0]);
      if (auditionedNote) auditionMidiNote(track, auditionedNote.pitch, auditionedNote.velocity);
      midiNoteDrag = {
        mode: event.target.closest("[data-midi-note-resize]") ? "resize" : "move",
        trackId: track.id,
        scope: gestureScope(track),
        copyOnMove: event.altKey && !event.target.closest("[data-midi-note-resize]"),
        startX: event.clientX,
        startY: event.clientY,
        beatWidth: position.beatWidth,
        rowHeight: position.rowHeight,
        rulerHeight: position.rulerHeight,
        keyWidth: position.keyWidth,
        maxPitch: position.maxPitch,
        lastAuditionPitch: auditionedNote?.pitch,
        moved: false,
        selectedIds,
        originals: new Map(track.midiNotes.filter((note) => selectedIds.includes(note.id)).map((note) => [note.id, structuredClone(note)])),
      };
      event.preventDefault();
      return;
    }

    if (surface && event.clientX >= surface.getBoundingClientRect().left + (Number(surface.dataset.keyWidth) || 46)) {
      const position = midiGridPosition(surface, event.clientX, event.clientY);
      midiMarquee = { trackId: track.id, scope: gestureScope(track), surface, start: position, current: position, additive: event.metaKey || event.ctrlKey || event.shiftKey, moved: false };
      event.preventDefault();
    }
  });

  listen(window, "pointermove", (event) => {
    if (!guardGesture()) return;
    if (midiPlayheadDrag) {
      setMidiPlayheadFromClientX(midiPlayheadDrag.surface, event.clientX, event);
      event.preventDefault();
      return;
    }
    if (midiEventDrag) {
      const point = pianoRollPanel.querySelector(`[data-midi-event-id="${CSS.escape(midiEventDrag.event.id)}"]`);
      const grid = Number(store.project.gridDivision) || 0.25;
      const beatDelta = Math.round(((event.clientX - midiEventDrag.startX) / midiEventDrag.beatWidth) / grid) * grid;
      const valueDelta = -(event.clientY - midiEventDrag.startY) / 58 * (midiEventDrag.max - midiEventDrag.min);
      const nextBeat = Math.max(0, midiEventDrag.event.beat + beatDelta);
      const nextValue = Math.max(midiEventDrag.min, Math.min(midiEventDrag.max, midiEventDrag.event.value + valueDelta));
      if (point) {
        point.style.left = `${46 + nextBeat * midiEventDrag.beatWidth}px`;
        point.style.bottom = `${4 + ((nextValue - midiEventDrag.min) / (midiEventDrag.max - midiEventDrag.min)) * 58}px`;
      }
      event.preventDefault();
      return;
    }
    if (midiNoteDrag) {
      const grid = Number(store.project.gridDivision) || 0.25;
      const dx = event.clientX - (midiNoteDrag.startX ?? event.clientX);
      const dy = event.clientY - (midiNoteDrag.startY ?? event.clientY);
      if (!midiNoteDrag.moved && Math.hypot(dx, dy) <= 4) return;
      midiNoteDrag.moved = true;
      if (midiNoteDrag.mode === "velocity") {
        const first = midiNoteDrag.originals.values().next().value;
        for (const [id, original] of midiNoteDrag.originals) {
          const base = midiNoteDrag.uniform && first ? first.velocity : original.velocity;
          const value = Math.max(0.02, Math.min(1, base - dy / 62));
          const bar = pianoRollPanel.querySelector(`[data-midi-velocity-id="${CSS.escape(id)}"]`);
          if (bar) bar.style.height = `${Math.max(3, value * 62)}px`;
        }
      } else if (midiNoteDrag.mode === "resize") {
        const delta = resizeDelta(midiNoteDrag, dx);
        for (const [id, original] of midiNoteDrag.originals) {
          const button = pianoRollPanel.querySelector(`[data-midi-note-id="${CSS.escape(id)}"]`);
          const duration = Math.max(0.0625, snapBeat(store, original.durationBeats + delta));
          if (button) button.style.width = `${Math.max(8, duration * midiNoteDrag.beatWidth)}px`;
        }
      } else {
        const beatDelta = Math.round((dx / midiNoteDrag.beatWidth) / grid) * grid;
        const pitchDelta = Math.round(-dy / midiNoteDrag.rowHeight);
        const firstOriginal = midiNoteDrag.originals.values().next().value;
        const auditionPitch = firstOriginal ? Math.max(0, Math.min(127, firstOriginal.pitch + pitchDelta)) : null;
        if (auditionPitch !== null && auditionPitch !== midiNoteDrag.lastAuditionPitch) {
          midiNoteDrag.lastAuditionPitch = auditionPitch;
          const track = store.project.tracks.find((item) => item.id === midiNoteDrag.trackId);
          auditionMidiNote(track, auditionPitch, firstOriginal.velocity);
        }
        for (const [id, original] of midiNoteDrag.originals) {
          const button = pianoRollPanel.querySelector(`[data-midi-note-id="${CSS.escape(id)}"]`);
          if (!button) continue;
          const nextBeat = Math.max(0, original.startBeat + beatDelta);
          const nextPitch = Math.max(0, Math.min(127, original.pitch + pitchDelta));
          button.style.left = `${midiNoteDrag.keyWidth + nextBeat * midiNoteDrag.beatWidth}px`;
          button.style.top = `${(midiNoteDrag.rulerHeight || 0) + (midiNoteDrag.maxPitch - nextPitch) * midiNoteDrag.rowHeight + 2}px`;
        }
      }
      event.preventDefault();
      return;
    }
    if (!midiMarquee) return;
    const current = midiGridPosition(midiMarquee.surface, event.clientX, event.clientY);
    midiMarquee.current = current;
    midiMarquee.moved ||= Math.hypot(current.x - midiMarquee.start.x, current.y - midiMarquee.start.y) > 4;
    const box = midiMarquee.surface.querySelector("[data-midi-marquee]");
    if (box && midiMarquee.moved) {
      box.hidden = false;
      box.style.left = `${Math.max(midiMarquee.start.keyWidth, Math.min(midiMarquee.start.x, current.x))}px`;
      box.style.top = `${Math.max(midiMarquee.start.rulerHeight || 0, Math.min(midiMarquee.start.y, current.y))}px`;
      box.style.width = `${Math.abs(current.x - midiMarquee.start.x)}px`;
      box.style.height = `${Math.abs(current.y - midiMarquee.start.y)}px`;
    }
    event.preventDefault();
  });

  listen(window, "pointerup", (event) => {
    if (!guardGesture(true)) return;
    if (midiPlayheadDrag) {
      midiPlayheadDrag.surface.releasePointerCapture?.(midiPlayheadDrag.pointerId);
      midiPlayheadDrag = null;
      return;
    }
    if (midiEventDrag) {
      const state = midiEventDrag;
      midiEventDrag = null;
      const grid = Number(store.project.gridDivision) || 0.25;
      const beat = Math.max(0, state.event.beat + Math.round(((event.clientX - state.startX) / state.beatWidth) / grid) * grid);
      const value = Math.round(Math.max(state.min, Math.min(state.max, state.event.value - (event.clientY - state.startY) / 58 * (state.max - state.min))));
      setMidiEvent(store, { trackId: state.trackId, eventId: state.event.id, ...state.event, beat, value });
      return;
    }
    if (midiNoteDrag) {
      const state = midiNoteDrag;
      midiNoteDrag = null;
      if (!state.moved) return;
      const grid = Number(store.project.gridDivision) || 0.25;
      const dx = event.clientX - (state.startX ?? event.clientX);
      const dy = event.clientY - (state.startY ?? event.clientY);
      if (state.mode === "move" && state.copyOnMove) {
        store.beginHistoryGroup();
        try {
          const clipboard = copySelectedMidiNotes(store, { trackId: state.trackId });
          const pasted = pasteMidiNotes(store, { trackId: state.trackId, clipboard, atBeat: Math.max(0, clipboard.anchorBeat + Math.round((dx / state.beatWidth) / grid) * grid) });
          updateMidiNotes(store, { trackId: state.trackId, noteIds: pasted.noteIds, deltaPitch: Math.round(-dy / state.rowHeight) });
        } catch (error) { notifyError(error.message); }
        finally { store.endHistoryGroup(); }
        return;
      }
      try {
        if (state.mode === "resize") {
          resizeMidiNotes(store, { trackId: state.trackId, noteIds: state.selectedIds, deltaBeats: resizeDelta(state, dx) });
        } else if (state.mode === "velocity") {
          const first = state.originals.values().next().value;
          if (first && state.uniform) updateMidiNotes(store, { trackId: state.trackId, noteIds: state.selectedIds, velocity: Math.max(0.02, Math.min(1, first.velocity - dy / 62)) });
          else adjustMidiVelocities(store, { trackId: state.trackId, noteIds: state.selectedIds, delta: -dy / 62 });
        } else {
          updateMidiNotes(store, {
            trackId: state.trackId,
            noteIds: state.selectedIds,
            deltaBeat: Math.round((dx / state.beatWidth) / grid) * grid,
            deltaPitch: Math.round(-dy / state.rowHeight),
          });
        }
      } catch (error) {
        renderPianoRoll(store.project.tracks.find(item => item.id === store.project.selectedTrackId));
        notifyError(error.message);
      }
      return;
    }
    if (!midiMarquee) return;
    const state = midiMarquee;
    midiMarquee = null;
    if (!state.moved) {
      const track = store.project.tracks.find((item) => item.id === state.trackId);
      if (track?.selectedMidiNoteIds?.length) {
        window.clearTimeout(midiEmptyClickTimer);
        midiEmptyClickTimer = window.setTimeout(() => {
          midiEmptyClickTimer = 0;
          if (!gestureCurrent(state, true)) return;
          selectMidiNotes(store, { trackId: state.trackId, noteIds: [], additive: false });
        }, 220);
      }
      return;
    }
    selectMidiNotesInRange(store, {
      trackId: state.trackId,
      startBeat: state.start.beat,
      endBeat: state.current.beat,
      minPitch: state.start.pitch,
      maxPitch: state.current.pitch,
      additive: state.additive,
    });
  });

  listen(pianoRollPanel, "dblclick", (event) => {
    const lane = event.target.closest("[data-midi-event-lane]");
    if (lane && lane.dataset.lane !== "velocity") {
      const track = store.project.tracks.find((item) => item.id === store.project.selectedTrackId && item.kind === "midi");
      if (!track) return;
      const rect = lane.getBoundingClientRect();
      const keyWidth = Number(lane.dataset.keyWidth) || 46;
      const beatWidth = Number(lane.dataset.beatWidth) || 48;
      const min = Number(lane.dataset.min);
      const max = Number(lane.dataset.max);
      const beat = Math.max(0, (event.clientX - rect.left - keyWidth) / beatWidth);
      const ratio = Math.max(0, Math.min(1, (rect.bottom - event.clientY - 4) / 58));
      const laneType = lane.dataset.lane;
      setMidiEvent(store, {
        trackId: track.id,
        type: laneType.startsWith("cc") ? "cc" : laneType,
        controller: laneType.startsWith("cc") ? Number(laneType.slice(2)) : undefined,
        beat,
        value: Math.round(min + ratio * (max - min)),
      });
      event.preventDefault();
      return;
    }
    const surface = event.target.closest("[data-midi-grid]");
    if (!surface || event.target.closest("[data-midi-note-id], [data-midi-ruler]")) return;
    const track = store.project.tracks.find((item) => item.id === store.project.selectedTrackId && item.kind === "midi");
    if (!track) return;
    window.clearTimeout(midiEmptyClickTimer);
    midiEmptyClickTimer = 0;
    const position = midiGridPosition(surface, event.clientX, event.clientY);
    const note = addMidiNote(store, { trackId: track.id, pitch: position.pitch, startBeat: position.beat, durationBeats: Number(store.project.gridDivision) || 0.25 });
    if (!note?.removed) auditionMidiNote(track, note.pitch, note.velocity);
    event.preventDefault();
  });

  listen(pianoRollPanel, "contextmenu", (event) => {
    const point = event.target.closest("[data-midi-event-id]");
    if (!point) return;
    const track = store.project.tracks.find((item) => item.id === store.project.selectedTrackId && item.kind === "midi");
    if (!track) return;
    event.preventDefault();
    deleteMidiEvent(store, { trackId: track.id, eventId: point.dataset.midiEventId });
  });

  listen(pianoRollPanel, "click", (e) => {
    const zoomX = e.target.closest("[data-midi-zoom-x]");
    const zoomY = e.target.closest("[data-midi-zoom-y]");
    const fitView = e.target.closest("[data-midi-fit]");
    const clearButton = e.target.closest("[data-midi-clear]");
    const muteTake = e.target.closest("[data-midi-take-mute]");
    const selectTake = e.target.closest("[data-midi-take-select]");
    const hideTake = e.target.closest("[data-midi-take-hide]");
    const deleteTake = e.target.closest("[data-midi-take-delete]");
    const mergeTakes = e.target.closest("[data-midi-merge-takes]");
    const applyTranspose = e.target.closest("[data-midi-apply-transpose]");
    const applyVelocity = e.target.closest("[data-midi-apply-velocity]");
    const deleteSelected = e.target.closest("[data-midi-delete-selected]");
    const openInstrument = e.target.closest("[data-midi-open-instrument]");
    const track = store.project.tracks.find((item) => item.id === store.project.selectedTrackId);
    if (!track || track.kind !== "midi") return;
    try {
      if (openInstrument) {
        onOpenInstrument(track);
        return;
      }
      if (zoomX) {
        zoomPianoRoll(track, "x", Number(zoomX.dataset.midiZoomX) || 1);
        return;
      }
      if (zoomY) {
        zoomPianoRoll(track, "y", Number(zoomY.dataset.midiZoomY) || 1);
        return;
      }
      if (fitView) {
        setPianoView(track, track.midiEditorView || {}, { fit: true });
        return;
      }
      if (clearButton) {
        if (!window.confirm(`清空音轨「${track.name}」的全部 MIDI 音符（包括其他 Region 和 Take）？`)) return;
        clearMidiNotes(store, track.id);
        notifySuccess("已清空 MIDI 音符");
        return;
      }
      if (muteTake) {
        toggleMidiTakeMute(store, { trackId: track.id, takeId: muteTake.dataset.midiTakeMute });
        return;
      }
      if (selectTake) {
        track.selectedTakeId = selectTake.dataset.midiTakeSelect || null;
        keepVisibleSelection(track);
        store.emit();
        return;
      }
      if (hideTake) {
        toggleMidiTakeHidden(store, { trackId: track.id, takeId: hideTake.dataset.midiTakeHide });
        return;
      }
      if (deleteTake) {
        deleteMidiTake(store, { trackId: track.id, takeId: deleteTake.dataset.midiTakeDelete });
        notifySuccess("Take 已删除，可使用撤销恢复");
        return;
      }
      if (mergeTakes) {
        const result = mergeMidiTakes(store, { trackId: track.id });
        notifySuccess(`已合并 ${result.merged} 个 Take，共 ${result.notes} 个音符`);
        return;
      }
      if (e.target.closest("[data-midi-quantize]")) {
        const division = Number(pianoRollPanel.querySelector("[data-midi-quantize-division]")?.value) || Number(store.project.gridDivision) || 0.25;
        const strength = Number(pianoRollPanel.querySelector("[data-midi-quantize-strength]")?.value ?? 1);
        const result = quantizeMidiNotes(store, { trackId: track.id, division, strength });
        notifySuccess(`已量化 ${result.count} 个 MIDI 音符`);
        return;
      }
      if (applyTranspose) {
        const input = pianoRollPanel.querySelector("[data-midi-transpose]");
        const result = transformMidiNotes(store, { ...transformTarget(track), transposeSemitones: input?.value ?? 0 });
        notifySuccess(`已移调 ${result.changed} 个 MIDI 音符`);
        return;
      }
      if (applyVelocity) {
        const ratio = pianoRollPanel.querySelector("[data-midi-velocity-scale]");
        const args = ratio ? { velocityScale: ratio.value.trim() ? Number(ratio.value) / 100 : NaN } : { velocityValue: pianoRollPanel.querySelector("[data-midi-velocity]")?.value ?? 0.85 };
        const result = transformMidiNotes(store, { ...transformTarget(track), ...args });
        notifySuccess(`已调整 ${result.changed} 个 MIDI 音符力度`);
        return;
      }
      if (deleteSelected) {
        deleteSelectedMidiNotes(store, { trackId: track.id });
      }
    } catch (err) {
      notifyError(err.message);
    }
  });

  listen(pianoRollPanel, "input", (e) => {
    if (e.target.matches?.("[data-midi-velocity-scale]")) pianoRollPanel.dataset.velocityScale = e.target.value;
    const strength = e.target.closest?.("[data-midi-quantize-strength]");
    if (!strength) return;
    const output = pianoRollPanel.querySelector("[data-midi-quantize-strength-output]");
    if (output) output.textContent = `${Math.round(Math.max(0, Math.min(1, Number(strength.value) || 0)) * 100)}%`;
  });

  listen(pianoRollPanel, "change", (e) => {
    if (e.target.matches?.("[data-midi-velocity-mode], [data-midi-edit-scope]")) {
      if (e.target.matches("[data-midi-velocity-mode]")) pianoRollPanel.dataset.velocityMode = e.target.value;
      else pianoRollPanel.dataset.midiEditScope = e.target.value;
      renderPianoRoll(store.project.tracks.find(item => item.id === store.project.selectedTrackId));
      return;
    }
    const instrument = e.target.closest("[data-midi-instrument]");
    const midiChannel = e.target.closest("[data-midi-channel]");
    const midiProgram = e.target.closest("[data-midi-program]");
    const bankMsb = e.target.closest("[data-midi-bank-msb]");
    const bankLsb = e.target.closest("[data-midi-bank-lsb]");
    const takeSelect = e.target.closest("[data-midi-take]");
    const modeSelect = e.target.closest("[data-midi-take-mode]");
    const takeName = e.target.closest("[data-midi-take-name]");
    const noteStart = e.target.closest("[data-midi-note-start]");
    const noteDuration = e.target.closest("[data-midi-note-duration]");
    const noteVelocity = e.target.closest("[data-midi-note-velocity]");
    const laneSelect = e.target.closest("[data-midi-lane]");
    const colorMode = e.target.closest("[data-midi-color-mode]");
    const track = store.project.tracks.find((item) => item.id === store.project.selectedTrackId);
    if ((!instrument && !midiChannel && !midiProgram && !bankMsb && !bankLsb && !takeSelect && !modeSelect && !takeName && !noteStart && !noteDuration && !noteVelocity && !laneSelect && !colorMode) || !track || track.kind !== "midi") return;
    try {
      if (colorMode) {
        track.midiEditorView = { ...(track.midiEditorView || {}), colorMode: colorMode.value };
        store.emit({ history: false });
        return;
      }
      if (midiChannel || midiProgram || bankMsb || bankLsb) {
        const result = setMidiVoice(store, {
          trackId: track.id,
          channel: midiChannel ? Number(midiChannel.value) - 1 : undefined,
          program: midiProgram ? (midiProgram.value === "" ? null : Number(midiProgram.value) - 1) : undefined,
          bankMsb: bankMsb ? (bankMsb.value === "" ? null : Number(bankMsb.value)) : undefined,
          bankLsb: bankLsb ? (bankLsb.value === "" ? null : Number(bankLsb.value)) : undefined,
        });
        notifyInfo(`MIDI 音色已更新：Channel ${result.channel + 1}${result.program === null ? "" : ` · Program ${result.program + 1}`}`);
        return;
      }
      if (laneSelect) {
        pianoRollPanel.dataset.midiLane = laneSelect.value;
        renderPianoRoll(track);
        return;
      }
      if (noteStart) {
        updateMidiNotes(store, { trackId: track.id, startBeat: Number(noteStart.value) });
        return;
      }
      if (noteDuration) {
        resizeMidiNotes(store, { trackId: track.id, durationBeats: Number(noteDuration.value) });
        return;
      }
      if (noteVelocity) {
        updateMidiNotes(store, { trackId: track.id, velocity: Math.max(1, Math.min(127, Number(noteVelocity.value) || 1)) / 127 });
        return;
      }
      if (modeSelect) {
        setMidiTakeMode(store, { trackId: track.id, mode: modeSelect.value });
        return;
      }
      if (takeName) {
        renameMidiTake(store, { trackId: track.id, takeId: track.selectedTakeId, name: takeName.value });
        return;
      }
      if (takeSelect) {
        track.selectedTakeId = takeSelect.value || null;
        keepVisibleSelection(track);
        store.emit();
        return;
      }
      const external = instrument.value === "external-midi";
      const piano = instrument.value === "piano";
      const drums = instrument.value === "drums";
      const nativeAu = instrument.value.startsWith("native:au:");
      const output = midiOutput.selectedOutput();
      setMidiInstrument(store, {
        trackId: track.id,
        type: external ? "external-midi" : nativeAu ? "native-au-instrument" : drums ? "builtin-drums" : piano ? "builtin-piano" : "builtin-synth",
        waveform: external ? "triangle" : instrument.value,
        pluginId: nativeAu ? instrument.value : "",
        outputId: external ? midiOutput.outputId : "",
        outputName: external ? output?.name || "" : "",
      });
      notifyInfo(external
        ? (output ? `已切换为外部 MIDI 音源：${output.name || "外部设备"}` : "已切换为外部 MIDI 音源，请在顶部选择 MIDI 输出")
        : nativeAu
          ? `已切换为 AU 音源：${instrument.options[instrument.selectedIndex]?.text || "本机音源"}；首次播放会先渲染`
          : `MIDI 音源已切换为${instrument.options[instrument.selectedIndex]?.text || "内置合成器"}`);
    } catch (err) {
      notifyError(err.message);
    }
  });

  listen(pianoRollPanel, "blur", (e) => {
    const takeName = e.target.closest?.("[data-midi-take-name]");
    const track = store.project.tracks.find((item) => item.id === store.project.selectedTrackId);
    if (!takeName || !track || track.kind !== "midi" || !track.selectedTakeId) return;
    renameMidiTake(store, { trackId: track.id, takeId: track.selectedTakeId, name: takeName.value });
  }, true);


  return () => {
    lifetime.abort();
    clearTimeout(midiEmptyClickTimer);
    if (midiPlayheadDrag) {
      const { surface, pointerId } = midiPlayheadDrag;
      if (surface.hasPointerCapture?.(pointerId)) surface.releasePointerCapture(pointerId);
    }
    midiNoteDrag = midiMarquee = midiEventDrag = midiPlayheadDrag = null;
  };
}
