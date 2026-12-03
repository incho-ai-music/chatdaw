const ACCOMPANIMENT_TOOLS = [{ type: "function", function: {
  name: "create_accompaniment",
  description: "在本地新增可编辑 MIDI 和弦、贝斯、电子鼓伴奏轨。支持工程和弦轨、明确和弦分析/手动和弦，以及无需和弦的纯节奏区间；先确认、不覆盖原轨、不调用生歌服务。不是哼唱自动配和声或歌曲鼓点识别。",
  parameters: { type: "object", properties: {
    mode: { type: "string", enum: ["analysis", "manual", "rhythm", "chord-track"], description: "analysis 使用已有和弦分析；manual 使用明确和弦列表；rhythm 只生成指定拍区间的电子鼓；chord-track 使用已保存的工程和弦轨" },
    sourceRange: { type: "object", properties: {
      startBeat: { type: "number", minimum: 0, maximum: 1000000 }, endBeat: { type: "number", minimum: 0, maximum: 1000000 },
    }, required: ["startBeat", "endBeat"], additionalProperties: false, description: "仅 chord-track 可用，明确源和弦轨的绝对四分音符拍区间 [startBeat,endBeat)，长度 1/16–4096 拍。与 sourceSectionId 互斥；两者均省略表示整轨，不自动读取选区" },
    sourceSectionId: { type: "string", minLength: 1, maxLength: 200, description: "仅 chord-track 可用，已保存 songSections.events 中的稳定段落 ID；采用该段落的完整拍区间，与 sourceRange 互斥。只读取范围内已有和弦，不从歌曲猜曲式或和声" },
    durationBeats: { type: "number", minimum: 0.0625, maximum: 4096, description: "rhythm 必填的四分音符拍时长，其他模式不可填写" },
    fileId: { type: "string", description: "analysis 必填，已有且已核对和弦分析的素材 ID 或唯一名称；不能猜测来源" },
    clipId: { type: "string", description: "analysis 可选，明确的音频片段 ID，必须属于 fileId；按裁切/伸缩映射。省略表示整份素材，不是当前选区" },
    chords: { type: "array", minItems: 1, maxItems: 256, description: "manual 必填，连续和弦段；与 fileId/clipId 互斥", items: { type: "object", properties: {
      root: { type: ["string", "null"], enum: ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B", null] },
      quality: { type: "string", enum: ["major", "minor", "major7", "minor7", "dominant7", "none"], description: "major/minor 为大小三和弦；major7=Cmaj7、minor7=Cm7、dominant7=C7。none 仅与 root=null 搭配表示休止" },
      durationBeats: { type: "number", minimum: 0.0625, maximum: 128, description: "四分音符拍数，不是小节数或秒数" },
    }, required: ["root", "quality", "durationBeats"], additionalProperties: false } },
    startBeat: { type: "number", minimum: 0, maximum: 1000000, description: "目标工程绝对拍；manual/整素材默认0，片段默认自身起点；chord-track 整轨默认首段位置，指定 sourceRange/sourceSectionId 时默认其起点。显式填写将来源区间起点移到此拍，保留空白，不猜播放头" },
    style: { type: "string", enum: ["sustain", "arpeggio", "pulse"], description: "长和弦/分解和弦/节奏和弦，默认 arpeggio" },
    parts: { type: "array", minItems: 1, maxItems: 3, uniqueItems: true, items: { type: "string", enum: ["chords", "bass", "drums"] }, description: "manual/analysis/chord-track 默认和弦+贝斯，鼓组需明确选择；rhythm 仅可选 drums，省略也为 drums" },
    drumPattern: { type: "string", enum: ["eighth", "sixteenth"], description: "启用 drums 才可填写，默认流行八分；sixteenth 为流行十六分" },
    drumDensity: { type: "string", enum: ["low", "normal", "high"], description: "启用 drums 才可填写，默认 normal；密度调整踩镲触发数量" },
    velocity: { type: "number", minimum: 0.1, maximum: 1, description: "0.1–1 的归一化力度，默认 0.72，不是 1–127" },
    instrument: { type: "string", enum: ["piano", "synth"], description: "和弦音源默认 piano；贝斯始终为内置合成器" },
  }, required: ["mode"], additionalProperties: false },
} }];

const ACCOMPANIMENT_PROMPT = `本地和弦伴奏工具 create_accompaniment 与 Suno 生歌、音潮 Reference 是不同能力，不上传音频，不消耗生歌额度。
用户明确按某个已保存的主歌/副歌等段落生成伴奏时，先核对工程 songSections.events，使用 mode=chord-track 与 sourceSectionId=该段落稳定ID，不能同时给 sourceRange。名称必须唯一且确切匹配；多个同名副歌时澄清开始拍或具体ID，不默认第一段、不按type或当前选择猜测。不存在的段落要请用户先建立，不能回退到整条和弦轨。该模式只从段落范围内已有工程和弦取材，不分析原歌曲或自动配和声；范围内无和弦/全休止明确失败，不擅自填和弦。sourceSectionId 与 analysis/manual/rhythm互斥。省略startBeat保持段落起点，显式填写可平移输出，保留整段首尾空白。确认卡必须包含段落名、来源与输出范围、声部和实际数量，段落/和弦/时序变化后必须重新确认。生成轨道是独立副本，之后修改/删除段落不会自动重写已经生成的MIDI；也不替换旧伴奏。"当前段落"的UI选择未公开，不从当前音轨或时间选择推断；先澄清段落名称/范围。
工程公开状态有 chordTrack.events 时，可用 mode=chord-track 按已保存的和弦轨生成伴奏（含间隙/N.C.）。默认整轨；用户明确要求某拍区间时传 sourceRange={startBeat,endBeat}，半开区间、四分音符拍，最多4096拍；与手动/分析/rhythm模式互斥。没有 sourceRange 不得声称只处理当前选区。用户明确要求当前时间选区时，先读工程，核对 timeSelection.enabled 和起止拍，再把明确数值填入 sourceRange；时间选区即使限定某音轨，也只采用时间边界，来源仍是全局和弦轨，不处理那条音轨的音频/MIDI。小节编号不等于从0开始的绝对拍，按拍号映射换算，不能猜边界或缺失和弦。
省略 startBeat 保留来源绝对位置；整轨显式填写将首段平移到该拍，有 sourceRange 时则将整个区间起点平移到该拍，保留首尾空白/休止；输出 Region 覆盖整个指定区间。不得同时传入 fileId/clipId/chords/durationBeats。没有和弦轨则请用户先添加；空白或全休止范围不生成假音符。该工具只读和弦轨并新增独立 MIDI 轨，不能编辑和弦轨本身；修改和弦轨也不会自动改写以前生成的 MIDI。
用户要求根据和弦添加可编辑伴奏时使用此工具。先确认已有素材的和弦分析，或用户明确提供的和弦；不把单声部哼唱旋律当成已知和弦，不擅自填写 C-Am-F-G。用户需要创作和弦时先提出建议并请其确认。
analysis 必须明确 fileId，针对已上轨片段时同时给 clipId，且两者必须属于同一素材；不按最早片段猜测。省略 clipId 代表整份素材；analysis/manual 模式不接受 sourceRange，不得声称仅作用于选区。伴奏必须是当前工具批次的第一个写操作；若需要先分析新素材或修改速度/和弦，先完成这些步骤再读取工程、重新规划伴奏，不能在同批未完成的修改上预先确认音符数量。
manual 用结构化 chords，根音为升号记法，支持 major/minor 大小三和弦、major7 大七(Cmaj7)、minor7 小七(Cm7)、dominant7 属七(C7)及 N.C.；三类七和弦不能混淆，不丢掉七度音。音频分析仍只输出大小三和弦，不宣称能识别七和弦；明确七和弦用 manual。九和弦、减七、挂留、转位低音仍不支持，先澄清。小节数按工程拍号换算成四分音符拍，力度百分比换为 0.1–1。
鼓组为本地合成电子鼓，GM 36 底鼓、38 军鼓、42 闭合踩镲，不是钢琴替代音，也不是完整 GM 鼓组。仅生成鼓轨时用 mode=rhythm，明确 durationBeats，不能填写 fileId/clipId/chords/style/instrument；若与和弦/贝斯一起生成，在 manual/analysis 的 parts 显式加入 drums。鼓组默认不添加，模板 eighth/sixteenth，密度 low/normal/high。按工程拍号小节相位定位，不从每个和弦重新起拍；N.C./空白不触发新鼓点。跨拍号变更需要分段生成。不自动识别真实歌曲鼓点，不声称能仿制任意鼓手或风格。
用户确认卡由应用展示来源、范围、织体、音源、声部、和弦/音符数量；确认后一次新增 MIDI 轨，不覆盖原轨。用户需要先听或A/B比较时，仍用create_accompaniment规划明确来源，确认卡提供“试听 / A-B 对比”打开现有伴奏窗口；准备与采用候选都不写工程，回到确认卡后再次确认才新增轨道。不自动播放、不把“已准备”说成用户已试听；不传A/B槽位或草稿对象到工具参数。用户可在窗口修改织体/内置音源/力度/鼓模板密度，但不能改变来源/范围/声部，最终确认卡显示实际选择。回执如含auditionChoice，其variant和parameters为用户最终选择，应以实际执行参数报告结果，不继续复述模型最初参数。执行返回稳定 trackIds，后续修改新轨须先读取工程并用这些 ID，不把当前/旧同名轨当新轨。
只在工具实际通过后报告新增伴奏；失败、取消、过期或未通过校验不能说完成。不宣称这是 AI 自动和声或完整编曲。`;

module.exports = { ACCOMPANIMENT_TOOLS, ACCOMPANIMENT_PROMPT };
