

export function setBpm(store, engine, bpm) {
  const v = Math.max(40, Math.min(240, Number(bpm) || 120));
  store.project.bpm = v;
  const futureChanges = (Array.isArray(store.project.tempoMap) ? store.project.tempoMap : [])
    .map((item) => ({ beat: Math.max(0, Number(item?.beat) || 0), bpm: Math.max(1, Math.min(999, Number(item?.bpm) || v)) }))
    .filter((item) => item.beat > 0)
    .sort((left, right) => left.beat - right.beat)
    .filter((item, index, items) => index === 0 || item.beat !== items[index - 1].beat);
  store.project.tempoMap = [{ beat: 0, bpm: v }, ...futureChanges];
  store.emit();
  return v;
}
