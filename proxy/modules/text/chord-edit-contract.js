const CHORD_EDIT_TOOLS = [{ type: "function", function: {
  name: "edit_chord_track",
  description: "编辑全局工程和弦轨：追加明确进行、按稳定ID修改/删除一段，或整轨移调。只改和弦标记，不改音频、MIDI、调号或已有伴奏；由应用显示完整修改并确认。",
  parameters: { type: "object", properties: {
    action: { type: "string", enum: ["append", "update", "delete", "transpose"] },
    eventId: { type: "string", minLength: 1, maxLength: 200, description: "仅update/delete必填，chordTrack.events中的稳定ID，不接受和弦名称或当前选择" },
    startBeat: { type: "number", minimum: 0, maximum: 1000000, description: "append/update必填，从0开始的绝对四分音符拍，不是小节号" },
    root: { type: ["string", "null"], enum: ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B", null], description: "仅update必填；null表示N.C." },
    quality: { type: "string", enum: ["major", "minor", "major7", "minor7", "dominant7", "none"], description: "仅update必填；none仅搭配null根音" },
    durationBeats: { type: "number", minimum: 0.0625, maximum: 4096, description: "仅update必填，完整时长；终点不超过1000000拍" },
    chords: { type: "array", minItems: 1, maxItems: 256, description: "仅append必填，从startBeat连续追加，不覆盖已有段", items: { type: "object", properties: {
      root: { type: ["string", "null"], enum: ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B", null] },
      quality: { type: "string", enum: ["major", "minor", "major7", "minor7", "dominant7", "none"] },
      durationBeats: { type: "number", minimum: 0.0625, maximum: 4096 },
    }, required: ["root", "quality", "durationBeats"], additionalProperties: false } },
    semitones: { type: "integer", minimum: -12, maximum: 12, description: "仅transpose必填，非零；作用于整个工程和弦轨，N.C.不变" },
  }, required: ["action"], additionalProperties: false },
} }];
const CHORD_EDIT_PROMPT = `edit_chord_track只修改全局chordTrack.events，不是音频效果、MIDI移调或自动重配伴奏。先读取工程和弦与时序。
append必须明确startBeat和1–256段chords，每段完整root/quality/durationBeats，从起始拍连续追加。update必须提供已有稳定eventId及完整root/quality/startBeat/durationBeats；只要求改一个字段时保留刚读取的其他字段，不重置默认值。delete只传action/eventId。不能以和弦标签、当前选择、音轨ID猜测和弦段；同名和弦很多，必须读取稳定ID，找不到则澄清。
transpose仅传action/semitones，作用于整个和弦轨，-12到12非零整数半音，保留质量、ID、时序及N.C.；和弦标记没有八度，正负12半音不改变根音，会提示无需修改，不声称执行了八度移调。不能声称已移调音频/MIDI或修改调号。用户只想局部移调时不要擅自用整轨移调。
支持12个升号根音C/C#/D/D#/E/F/F#/G/G#/A/A#/B和major/minor/major7/minor7/dominant7；N.C.必须root=null且quality=none。其他和弦类型如sus/9/减和弦及转位不得静默简化，先澄清。开始/时长为从0开始绝对四分音符拍，小节须依拍号图换算，不明确则询问。最短1/16拍、单段最长4096拍、终点不超过1000000、整轨最多1024段，重叠整批拒绝，不自动挪动/覆盖邻段。
本批只能有一个和弦编辑写操作，不与其他写操作混合，只读可同批；应用确认卡显示全部修改，模型不能自称确认。完成后重新读取工程，再另行规划并确认伴奏；已有MIDI不会自动重配。失败/取消/过期/配额或后置校验失败不声称完成、不换对象重试。回执action/before/after为完整受影响事件，transpose额外含semitones；支持工程保存及单次撤销。`;
module.exports = { CHORD_EDIT_TOOLS, CHORD_EDIT_PROMPT };
