import { clipSourceDurationSec, detectBufferTransients, timelineOffsetForSourceTime } from "../audio/clip-edit.js";
import { createAsyncEditGuard } from "./async-state.js";
import { beatToSeconds, secondsToBeat } from "../foundation/tempo-map.js";
import { prepareFieldOperation, reportOperation } from "./operations.js";

function state(store, id, { position = false } = {}) {
  const found = store.findClip(id), file = found && store.getFile(found.clip.fileId);
  if (!found || !file) return null;
  const clip = found.clip;
  return JSON.stringify({
    id: clip.id, trackId: found.track.id, fileId: file.id, source: file.objectUrl, storageKey: file.storageKey, duration: file.durationSec,
    markers: clip.transientMarkers || [],
    ...(position ? { startBeat: clip.startBeat, offsetSec: Number(clip.offsetSec) || 0, durationSec: clip.durationSec, sourceDurationSec: clipSourceDurationSec(clip) } : {}),
  });
}

async function calculate(engine, clip, assertCurrent) {
  assertCurrent();
  const buffer = await engine.getBuffer(clip.fileId);
  assertCurrent();
  if (!buffer) throw new Error("片段音频不可用，无法检测瞬态");
  return detectBufferTransients(buffer);
}

export async function analyzeClipTransients(store, engine, { clipId, history = true, signal = null, onOperationCommitted } = {}) {
  const found = store.findClip(clipId);
  if (!found) throw new Error("片段不存在");
  const initial = state(store, clipId);
  const assertCurrent = createAsyncEditGuard(store, { signal, isCurrent: () => initial !== null && state(store, clipId) === initial });
  const markers = await calculate(engine, found.clip, assertCurrent);
  assertCurrent();
  const record = onOperationCommitted && prepareFieldOperation(store, "transients", [{ entity: "clip", id: clipId, key: "transientMarkers" }]);
  if (history) store.pushHistory?.();
  store.findClip(clipId).clip.transientMarkers = markers;
  reportOperation(store, onOperationCommitted, record);
  store.emit({ history });
  return { clipId, count: markers.length, markers };
}

export async function alignClipTransients(store, engine, {
  clipId, referenceClipId, transientIndex = 0, referenceTransientIndex = 0, history = true, signal = null, onOperationCommitted,
} = {}) {
  const target = store.findClip(clipId), reference = store.findClip(referenceClipId);
  if (!target || !reference) throw new Error("请选择需要对齐的两个音频片段");
  if (clipId === referenceClipId) throw new Error("瞬态对齐需要两个不同片段");
  if (state(store, clipId) === null || state(store, referenceClipId) === null) throw new Error("瞬态对齐的源素材不可用");
  const fingerprint = () => JSON.stringify({
    target: state(store, clipId, { position: true }), reference: state(store, referenceClipId, { position: true }),
    bpm: store.project.bpm, tempoMap: store.project.tempoMap,
  });
  const initial = fingerprint();
  const assertCurrent = createAsyncEditGuard(store, { signal, isCurrent: () => fingerprint() === initial });
  assertCurrent();
  // Stage both analyses; a failed reference must not leave a half-written target analysis.
  const targetMarkers = target.clip.transientMarkers?.length ? target.clip.transientMarkers : await calculate(engine, target.clip, assertCurrent);
  assertCurrent();
  const referenceMarkers = reference.clip.transientMarkers?.length ? reference.clip.transientMarkers : await calculate(engine, reference.clip, assertCurrent);
  assertCurrent();
  const within = (clip, markers) => markers.filter(marker => marker.timeSec >= (Number(clip.offsetSec) || 0)
    && marker.timeSec <= (Number(clip.offsetSec) || 0) + clipSourceDurationSec(clip));
  const targetMarker = within(target.clip, targetMarkers)[Math.max(0, Math.round(Number(transientIndex) || 0))];
  const referenceMarker = within(reference.clip, referenceMarkers)[Math.max(0, Math.round(Number(referenceTransientIndex) || 0))];
  if (!targetMarker || !referenceMarker) throw new Error("所选片段内没有可用瞬态，请先检测瞬态或检查片段裁剪范围");
  const referenceTime = beatToSeconds(reference.clip.startBeat, store.project.tempoMap, store.project.bpm) + timelineOffsetForSourceTime(reference.clip, referenceMarker.timeSec);
  const startBeat = secondsToBeat(Math.max(0, referenceTime - timelineOffsetForSourceTime(target.clip, targetMarker.timeSec)), store.project.tempoMap, store.project.bpm);
  assertCurrent();
  const record = onOperationCommitted && prepareFieldOperation(store, "align", [
    { entity: "clip", id: clipId, key: "transientMarkers" }, { entity: "clip", id: referenceClipId, key: "transientMarkers" },
    { entity: "clip", id: clipId, key: "startBeat" },
  ]);
  if (history) store.pushHistory?.();
  const currentTarget = store.findClip(clipId), currentReference = store.findClip(referenceClipId);
  currentTarget.clip.transientMarkers = targetMarkers;
  currentReference.clip.transientMarkers = referenceMarkers;
  currentTarget.clip.startBeat = startBeat;
  store.project.selectedClipId = clipId;
  store.project.selectedClipIds = [clipId, referenceClipId];
  store.project.selectedTrackId = currentTarget.track.id;
  reportOperation(store, onOperationCommitted, record);
  store.emit({ history });
  return { clipId, referenceClipId, startBeat, targetTransientSec: targetMarker.timeSec, referenceTransientSec: referenceMarker.timeSec };
}
