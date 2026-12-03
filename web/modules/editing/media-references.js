export function referencesAudioFiles(value, ids) {
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(([key, item]) => (key === "fileId" || key.endsWith("FileId")) && ids.has(item)
    || referencesAudioFiles(item, ids));
}
