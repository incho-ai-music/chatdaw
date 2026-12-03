const keys = ["generationProvider", "generationTrackId", "generationTaskId", "generationRequestId", "generationTitle", "generationLyrics", "generationStyle", "generationSourceFileId", "generationSourceStartSeconds", "generationSourceEndSeconds",
  "generationFamilyId", "generationSimilarity", "generationCandidateCount", "generationCreatedAt", "generationDisposition", "generationFavorite",
  "referenceOriginKind", "referenceOriginId", "referenceOriginTrackId", "referenceOriginFileId", "referenceOriginLabel", "referenceOriginStart", "referenceOriginEnd", "referenceOriginSignature"];
export function pickGenerationMetadata(value = {}) {
  return Object.fromEntries(keys.filter(key => value[key] !== undefined).map(key => [key, String(value[key] ?? "")]));
}
