const SONG_SECTION_TOOLS = [{ type: "function", function: {
  name: "edit_song_section",
  description: "新增、修改或删除全局曲式段落标记。只改标记，不移动/删除音频、MIDI或已有伴奏；先核对当前段落，再由应用展示修改前后并确认。不是自动曲式识别或剪辑整段音乐。",
  parameters: { type: "object", properties: {
    action: { type: "string", enum: ["add", "update", "delete"] },
    sectionId: { type: "string", minLength: 1, maxLength: 200, description: "update/delete必填，已有songSections.events的稳定ID或唯一完整名称；add禁止填写。同名须澄清，不能猜当前选择" },
    name: { type: "string", minLength: 1, maxLength: 48, description: "add/update必填，完整新名称，无首尾空格或换行；delete禁止填写" },
    type: { type: "string", enum: ["intro", "verse", "prechorus", "chorus", "bridge", "instrumental", "outro", "custom"], description: "add/update必填的段落类型；delete禁止填写" },
    startBeat: { type: "number", minimum: 0, maximum: 1000000, description: "add/update必填，从0开始的绝对四分音符拍，不是小节号或秒；delete禁止填写" },
    durationBeats: { type: "number", minimum: 0.0625, maximum: 4096, description: "add/update必填的完整四分音符拍时长；终点不超过1000000；delete禁止填写" },
  }, required: ["action"], additionalProperties: false },
} }];
const SONG_SECTION_PROMPT = `edit_song_section只编辑工程songSections.events中的全局曲式段落标记，不是音轨、音频片段、MIDI Region或真实音频的曲式识别。
先读取当前工程段落与时序。add必须明确name/type/startBeat/durationBeats，不接受sectionId；update必须指定已有段落稳定ID（或唯一完整名称）和完整新name/type/startBeat/durationBeats，不支持只传部分字段。用户只要求改名或改范围时，从刚读取的该段落填入其他未改字段，确认卡显示修改前后，不能重置成默认值。delete只传action和sectionId，不接受其他字段，仅移除标记，不删除媒体或已有伴奏。
多个同名段落须澄清开始拍或具体ID，不按第一段、当前音轨、选区或类型猜测。局部选中的段落未公开，不绑定“当前段落”。找不到段落不回退到其他标记。用户表达的是段落标记时，不调用delete_track/delete_time_selection等媒体编辑工具代替。
开始/时长是从0开始的绝对四分音符拍；用户给出小节时先按工程拍号/拍号图换算，不能把小节编号当拍，边界不明确时澄清。已有段落不能重叠，最多256个；不自动压缩、挪动、覆盖邻段或把后续媒体跟随移动。自动识别曲式或整体剪辑音乐不是本工具能力。
本批最多一个段落写操作，且不能与其他写操作混合。先完成并核对标记编辑，再读取新工程、用返回section.id规划后续伴奏并另行确认；不能在标记尚未写入时预先确认其伴奏或更多标记。只读查询可同批。应用确认后才发布，不接受模型自称已确认。
成功回执含action、section完整快照与previousSection；新增previousSection=null，删除section是被移除标记的快照。支持普通工程保存和单次撤销；不建立已生成MIDI自动重配关系。失败、取消、过期、配额或后置校验未通过时不能声称完成，不通过其他工具或对象重试。`;
module.exports = { SONG_SECTION_TOOLS, SONG_SECTION_PROMPT };
