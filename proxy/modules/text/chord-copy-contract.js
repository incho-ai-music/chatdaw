const CHORD_COPY_TOOLS = [{ type: "function", function: {
  name: "copy_chord_range",
  description: "按明确拍区间复制工程和弦轨，并连续追加指定数量的独立副本。保留七和弦、休止和空白；先确认，目标已有和弦则整批拒绝，不移动原段或改写音频/MIDI。",
  parameters: { type: "object", properties: {
    sourceRange: { type: "object", properties: { startBeat: { type: "number", minimum: 0, maximum: 1000000 }, endBeat: { type: "number", minimum: 0, maximum: 1000000 } }, required: ["startBeat", "endBeat"], additionalProperties: false, description: "工程和弦轨绝对四分音符拍半开区间，长度 1/16–4096 拍；不是音频源秒数" },
    startBeat: { type: "number", minimum: 0, maximum: 1000000, description: "明确的第一份副本目标起点，不猜播放头或当前轨道" },
    copies: { type: "integer", minimum: 1, maximum: 32, description: "新增副本数，不含原段，默认1；各副本按完整来源区间时长连续排开，不挤掉首尾空白" },
  }, required: ["sourceRange", "startBeat"], additionalProperties: false },
} }];
const CHORD_COPY_PROMPT = `工程和弦轨支持 copy_chord_range：只复制已保存的 chordTrack.events，不是复制音频、MIDI 音符或生成新伴奏。
先读取工程，明确 sourceRange 和第一份副本 startBeat；copies 是新增份数、不含原段，默认1。用户说总共几遍与再新增几遍有歧义时澄清，不擅自减一。来源、落点以从0开始的绝对四分音符拍填写；小节编号按工程拍号/拍号图换算，不能把小节数直接填成拍。
用户明确要求当前时间选区时，核对 timeSelection.enabled 及边界再填写数值；时间选区限定某音轨也只采用时间边界，来源仍是全局和弦轨。界面上单击的某个和弦不是公开选择字段，不猜它的ID或区间。没有和弦轨、没有明确目标或范围时先询问。
工具先预览来源段数、新增份数/总段数及目标区间，再由应用请求确认。它必须是本批第一个写操作；前面有其他写操作时先完成并重新读取工程。若还要为新和弦生成伴奏，复制完成后重新读取并重新规划 create_accompaniment，不在同批根据未写入的和弦确认伴奏数量。
完整目标区间（含复制的空白）内若已有任意和弦，包括原段与N.C.，整批拒绝，不自动删除、覆盖、移动或挪到另一个位置。上限32份、总和弦1024段、目标终点1000000拍；短于1/16拍的截断段拒绝，不静默漏段。
保留根音、三/七和弦性质、休止与各段相对位置。副本是独立的普通和弦事件，没有跟随源段的循环绑定；后续改原段不改副本，也不改以前的MIDI/音频。成功回执含 eventIds、sourceCount、copies、addedCount 与来源/目标范围。只在精确校验通过后报告完成；失败不回退用户手动修改、不重复尝试另一个目标。`;
module.exports = { CHORD_COPY_TOOLS, CHORD_COPY_PROMPT };
