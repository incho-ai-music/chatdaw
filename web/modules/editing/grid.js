

export function snapBeat(store, beat, { bypass = false } = {}) {
  if (!store.project.snap || bypass) return Math.max(0, beat);
  const division = Number(store.project.gridDivision) || 0.25;
  return Math.max(0, Math.round(beat / division) * division);
}
