export const SONG_SECTION_TYPES = Object.freeze(["intro", "verse", "prechorus", "chorus", "bridge", "instrumental", "outro", "custom"]);

export function validateSongSectionFields(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(k => !["name", "type", "startBeat", "durationBeats"].includes(k))) throw new Error("段落字段无效");
  if (typeof value.name !== "string" || !value.name.trim() || value.name !== value.name.trim() || [...value.name].length > 48 || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(value.name)) throw new Error("段落名称须为 1–48 个字符，不含换行或首尾空格");
  if (!SONG_SECTION_TYPES.includes(value.type)) throw new Error("段落类型无效");
  if (!Number.isFinite(value.startBeat) || value.startBeat < 0 || !Number.isFinite(value.durationBeats) || value.durationBeats < 1 / 16 || value.durationBeats > 4096 || value.startBeat + value.durationBeats > 1e6) throw new Error("段落须为有效拍区间，时值 1/16–4096 拍，终点不超过 1000000 拍");
  return { name: value.name, type: value.type, startBeat: value.startBeat, durationBeats: value.durationBeats };
}

export function validateSongSections(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(k => k !== "events") || !Array.isArray(value.events) || value.events.length > 256) throw new Error("段落数据无效，最多支持 256 个段落");
  const ids = new Set();
  const events = value.events.map(event => {
    if (!event || typeof event !== "object" || Array.isArray(event)) throw new Error("段落数据无效");
    const { id, ...fields } = event;
    if (typeof id !== "string" || !id.trim() || id.length > 200 || ids.has(id)) throw new Error("段落 ID 无效或重复");
    ids.add(id); return { id, ...validateSongSectionFields(fields) };
  }).sort((a, b) => a.startBeat - b.startBeat);
  for (let i = 1; i < events.length; i++) if (events[i].startBeat < events[i - 1].startBeat + events[i - 1].durationBeats - 1e-9) throw new Error("段落不能重叠，请调整起止位置");
  return { events };
}
