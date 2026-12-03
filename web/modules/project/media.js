import { clipSourceDurationSec } from "../audio/clip-edit.js";

export function requiredAudioDuration(project, fileId, originalDuration = 0) {
  let duration = 0;
  const inspect = (track, depth = 0) => {
    if (!track || depth > 4) return;
    for (const clip of track.clips || []) {
      if (clip.fileId !== fileId) continue;
      duration = Math.max(duration, Math.max(0, Number(clip.offsetSec) || 0) + clipSourceDurationSec(clip));
    }
    if (track.externalAudioFileId === fileId) duration = Math.max(duration, originalDuration);
    if (track.freezeState?.status === "frozen") {
      if (track.freezeState.renderedFileId === fileId) duration = Math.max(duration, originalDuration);
      inspect(track.freezeState.sourceTrack, depth + 1);
    }
  };
  for (const track of project.tracks || []) inspect(track);
  return duration;
}
