const KEYS = ["A", "B"];
export function createAccompanimentComparison() {
  const slots = new Map(KEYS.map(key => [key, { settings: null, candidate: null, controller: null, version: 0 }]));
  let active = "A";
  function slot(key = active) { if (!slots.has(key)) throw new Error("伴奏草稿只支持 A/B"); return slots.get(key); }
  function discard(key) { const s = slot(key); s.controller?.abort(); s.controller = null; s.candidate = null; s.version++; }
  function invalidate({ all = false } = {}) { for (const key of all ? KEYS : [active]) { discard(key); if (all) slot(key).settings = null; } }
  function isCurrent(task) { const s = slot(task.key); return active === task.key && s.version === task.version && s.controller?.signal === task.signal && !task.signal.aborted; }
  function assertCurrent() { for (const s of slots.values()) s.candidate?.session.assertCurrent(); }
  return {
    get active() { return active; },
    setSettings(settings) { slot().settings = structuredClone(settings); },
    getSettings() { return structuredClone(slot().settings); },
    select(key) {
      const next = slot(key), previous = slot();
      if (key !== active && previous.controller && !previous.candidate) discard(active);
      if (next.settings === null) next.settings = structuredClone(previous.settings);
      active = key;
    },
    invalidate,
    reset() { invalidate({ all: true }); active = "A"; },
    begin(settings) { invalidate(); const s = slot(); s.settings = structuredClone(settings); s.controller = new AbortController(); return { key: active, version: s.version, signal: s.controller.signal }; },
    isCurrent,
    complete(task, session, rendered) {
      if (!isCurrent(task)) return false;
      session.assertCurrent();
      slot().candidate = { session, rendered: { blob: rendered.blob, durationSec: rendered.durationSec } }; return true;
    },
    fail(task) { if (!isCurrent(task)) return false; invalidate(); return true; },
    current() { const c = slot().candidate; return c ? { session: c.session, rendered: { ...c.rendered } } : null; },
    states() { return KEYS.map(key => ({ key, ready: Boolean(slot(key).candidate) })); },
    assertCurrent,
    takeCurrent() {
      assertCurrent(); const s = slot(), candidate = s.candidate, controller = s.controller;
      if (!candidate) throw new Error("当前草稿尚未准备试听");
      s.controller = null; s.candidate = null; invalidate({ all: true }); active = "A";
      return { ...candidate, dispose: () => controller?.abort() };
    },
    publish() {
      assertCurrent(); const c = slot().candidate;
      if (!c) throw new Error("当前草稿尚未准备试听，未新增轨道");
      const result = c.session.publish(); invalidate({ all: true }); return result;
    },
  };
}
