function defineDawTool(name, description, properties = {}, required = []) {
  const parameters = { type: "object", properties };
  if (required.length) parameters.required = required;
  return { type: "function", function: { name, description, parameters } };
}

const DAW_TOOLS = [
  {
    type: "function",
    function: {
      name: "get_project_state",
      description: "获取当前 DAW 工程摘要（BPM、轨道、clips、文件库）",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "generate_music",
      description:
        "用音乐生成服务生成歌曲。默认等待全部返回歌曲并加入左侧文件区；返回的歌词会同时显示在助手和对应素材中。用户提供完整歌词时使用 customMode。默认不上轨，除非用户明确要求上轨。",
      parameters: {
        type: "object",
        properties: {
          prompt: { type: "string", description: "生成描述、曲风或主题；customMode 下也可作为歌词为空时的文本提示" },
          lyrics: { type: "string", description: "用户提供的完整歌词；填写后用于 customMode，不要改写歌词内容" },
          style: { type: "string", description: "曲风、编制、人声和制作方向，例如华语流行、女声、钢琴与弦乐" },
          customMode: { type: "boolean", description: "是否使用自定义歌词模式；有完整歌词时设为 true" },
          instrumental: {
            type: "boolean",
            description: "是否纯音乐（无人声）",
          },
          title: { type: "string", description: "可选标题" },
        },
        required: ["prompt"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "generate_image",
      description:
        "使用图片生成服务生成图片。适合专辑封面、单曲封面和视觉素材；结果只显示在助手对话区并可下载，不会自动进入音轨或音频文件区。用户给出主题时，把它整理成完整的图片提示词；用户已给 prompt 时保留其创作意图。",
      parameters: {
        type: "object",
        properties: {
          prompt: { type: "string", description: "完整的图片生成提示词" },
          size: {
            type: "string",
            enum: ["1024x1024"],
            description: "图片尺寸；专辑封面默认使用 1024x1024",
          },
        },
        required: ["prompt"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "generate_lrc",
      description:
        "制作标准 LRC 歌词文件。用户需要制作、整理或导出 LRC 时调用；必须提供歌词正文。已有时间戳会尽量保留，只有纯歌词时由文本模型生成近似时间轴，不能声称与音频逐字精准同步。结果在助手区显示并可下载为 .lrc 文件。",
      parameters: {
        type: "object",
        properties: {
          lyrics: { type: "string", description: "歌词正文，可包含已有的 [mm:ss.xx] 时间戳" },
          title: { type: "string", description: "可选歌曲标题" },
          artist: { type: "string", description: "可选歌手名" },
          album: { type: "string", description: "可选专辑名" },
          durationSeconds: { type: "number", description: "可选歌曲时长，用于生成更合理的近似时间轴" },
          timingMode: {
            type: "string",
            enum: ["auto", "preserve"],
            description: "auto 生成或整理时间轴；preserve 优先保留输入中的时间戳",
          },
          offsetMs: { type: "number", description: "可选整体时间偏移，单位毫秒" },
        },
        required: ["lyrics"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "align_lrc",
      description:
        "使用火山引擎自动字幕打轴，把当前选中的音频和用户提供的歌词对齐为精准 LRC。仅在用户明确要求精准打轴、音频同步或使用当前音频制作 LRC 时调用；必须提供歌词，fileId 未提供时使用当前选中片段的音频。该操作会将音频上传到已配置的火山引擎服务。",
      parameters: {
        type: "object",
        properties: {
          lyrics: { type: "string", description: "与音频对应的歌词正文，不要只提供歌名" },
          fileId: { type: "string", description: "音频素材名称或 ID；未提供时使用当前选中片段的素材" },
          title: { type: "string", description: "可选歌曲标题" },
          artist: { type: "string", description: "可选歌手名" },
          album: { type: "string", description: "可选专辑名" },
          offsetMs: { type: "number", description: "可选整体时间偏移，单位毫秒" },
          staPuncMode: {
            type: "integer",
            enum: [1, 2, 3],
            description: "火山引擎标点处理模式；默认 3，保留原歌词标点",
          },
        },
        required: ["lyrics"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "add_clip_to_track",
      description: "把文件区已有音频放到某条轨道（上轨）",
      parameters: {
        type: "object",
        properties: {
          fileId: { type: "string" },
          trackId: { type: "string" },
          startBeat: { type: "number" },
          startSeconds: { type: "number", description: "可用秒替代 startBeat" },
        },
        required: ["fileId"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "create_track",
      description: "新建音轨",
      parameters: {
        type: "object",
        properties: { name: { type: "string" } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "trim_clip",
      description: "裁剪 clip：设置音频内偏移与时长（秒）",
      parameters: {
        type: "object",
        properties: {
          clipId: { type: "string" },
          offsetSec: { type: "number" },
          durationSec: { type: "number" },
        },
        required: ["clipId"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "split_clip",
      description: "在指定拍位置分割 clip",
      parameters: {
        type: "object",
        properties: {
          clipId: { type: "string" },
          atBeat: { type: "number" },
          atSeconds: { type: "number", description: "可用秒替代 atBeat" },
        },
        required: ["clipId"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "move_clip",
      description: "移动 clip 到新起点（拍）或换轨",
      parameters: {
        type: "object",
        properties: {
          clipId: { type: "string" },
          startBeat: { type: "number" },
          startSeconds: { type: "number", description: "可用秒替代 startBeat" },
          trackId: { type: "string" },
        },
        required: ["clipId"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "set_track_volume",
      description: "设置轨道音量 0~1",
      parameters: {
        type: "object",
        properties: {
          trackId: { type: "string" },
          volume: { type: "number" },
          volumeDb: { type: "number", description: "可选，按 dB 指定；例如 -6" },
          volumePercent: { type: "number", description: "可选，0~100" },
        },
        required: ["trackId"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "set_track_pan",
      description: "设置轨道声像 -1~1",
      parameters: {
        type: "object",
        properties: {
          trackId: { type: "string" },
          pan: { type: "number" },
          panPercent: { type: "number", description: "可选，-100~100" },
        },
        required: ["trackId"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "set_track_send_reverb",
      description: "设置某条音轨发送到共享混响 Return Bus 的发送量，范围 0~1。",
      parameters: {
        type: "object",
        properties: {
          trackId: { type: "string" },
          value: { type: "number", description: "混响发送量 0~1" },
        },
        required: ["trackId", "value"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "set_master_volume",
      description: "设置 Master 主输出音量，范围 0~1。",
      parameters: {
        type: "object",
        properties: {
          volume: { type: "number" },
          volumeDb: { type: "number", description: "可选，按 dB 指定；例如 -6" },
          volumePercent: { type: "number", description: "可选，0~100" },
        },
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "toggle_track_mute",
      description: "切换某条音轨的 Mute 静音状态。",
      parameters: {
        type: "object",
        properties: {
          trackId: { type: "string" },
        },
        required: ["trackId"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "toggle_track_solo",
      description: "切换某条音轨的 Solo 独奏状态。",
      parameters: {
        type: "object",
        properties: {
          trackId: { type: "string" },
        },
        required: ["trackId"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "delete_clip",
      description: "删除指定片段。",
      parameters: {
        type: "object",
        properties: {
          clipId: { type: "string" },
        },
        required: ["clipId"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "duplicate_selected_clip",
      description: "重复当前选中的片段；多选时会按当前选区整体重复。",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "add_automation_point",
      description: "在指定拍位置写入自动化点。param 支持 volume、pan，或 plugin:<effectId>:<paramId>。",
      parameters: {
        type: "object",
        properties: {
          trackId: { type: "string" },
          param: { type: "string", description: "volume、pan，或 plugin:<效果器实例ID>:<参数ID>" },
          beat: { type: "number" },
          value: { type: "number" },
        },
        required: ["trackId", "param", "beat", "value"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "clear_automation",
      description: "清空某条音轨指定参数的自动化点。param 支持 volume、pan，或 plugin:<effectId>:<paramId>。",
      parameters: {
        type: "object",
        properties: {
          trackId: { type: "string" },
          param: { type: "string", description: "volume、pan，或 plugin:<效果器实例ID>:<参数ID>" },
        },
        required: ["trackId", "param"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_effect_plugins",
      description: "列出当前 DAW 可用的效果器插件，包含内置插件和已扫描到的本机 VST3/AU/CLAP 占位插件。",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "add_effect",
      description: "给轨道添加效果器：eq | reverb | delay",
      parameters: {
        type: "object",
        properties: {
          trackId: { type: "string" },
          type: { type: "string", enum: ["eq", "reverb", "delay"] },
        },
        required: ["trackId", "type"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "add_plugin_to_track",
      description: "给轨道添加插件。内置插件可实时处理；native:* 本机插件当前作为占位插件记录到工程，音频处理将在本地宿主阶段接入。",
      parameters: {
        type: "object",
        properties: {
          trackId: { type: "string" },
          pluginId: {
            type: "string",
            description: "插件 ID。可从 list_effect_plugins 获取，如 builtin:eq 或 native:vst3:<id>。",
          },
        },
        required: ["trackId", "pluginId"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "remove_effect",
      description: "移除轨道上某个效果器",
      parameters: {
        type: "object",
        properties: {
          trackId: { type: "string" },
          effectId: { type: "string" },
        },
        required: ["trackId", "effectId"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "move_effect",
      description: "调整某条音轨上插件链顺序，direction 为 up 或 down。",
      parameters: {
        type: "object",
        properties: {
          trackId: { type: "string" },
          effectId: { type: "string" },
          direction: { type: "string", enum: ["up", "down"] },
        },
        required: ["trackId", "effectId", "direction"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "copy_track_effects",
      description: "把一条音轨的插件链复制到另一条音轨。默认替换目标轨现有插件链。",
      parameters: {
        type: "object",
        properties: {
          sourceTrackId: { type: "string" },
          targetTrackId: { type: "string" },
          replace: { type: "boolean" },
        },
        required: ["sourceTrackId", "targetTrackId"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "set_plugin_param",
      description: "设置轨道插件参数。先通过 get_project_state 找 effectId，必要时通过 list_effect_plugins 查看参数范围。",
      parameters: {
        type: "object",
        properties: {
          trackId: { type: "string" },
          effectId: { type: "string" },
          paramId: { type: "string" },
          value: { type: "number" },
          paramValue: { type: "number", description: "可选，value 的单位化别名" },
          valueDb: { type: "number", description: "可选，按 dB 指定" },
          valueHz: { type: "number", description: "可选，按 Hz 指定" },
          valueSeconds: { type: "number", description: "可选，按秒指定" },
          valuePercent: { type: "number", description: "可选，0~100" },
        },
        required: ["trackId", "effectId", "paramId"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "toggle_plugin_bypass",
      description: "切换或设置轨道插件 bypass 状态。",
      parameters: {
        type: "object",
        properties: {
          trackId: { type: "string" },
          effectId: { type: "string" },
          bypass: { type: "boolean" },
        },
        required: ["trackId", "effectId"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "render_clip_with_plugins",
      description:
        "把指定片段按其所在音轨的插件链离线渲染成新 WAV，并放回左侧素材区。内置插件走浏览器离线渲染；native:* 本机插件会转交本地插件宿主。",
      parameters: {
        type: "object",
        properties: {
          clipId: {
            type: "string",
            description: "要渲染的片段 ID；如果用户说当前片段，可先通过 get_project_state 判断选中状态。",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "validate_export_readiness",
      description: "检查当前工程是否可以全曲导出，会返回缺失素材、本机插件限制和削波风险等问题。",
      parameters: { type: "object", properties: {} },
    },
  },
  defineDawTool("analyze_mix", "检查当前混音的导出风险、Master Limiter、侧链和本机效果器状态，返回结构化问题清单。"),
  defineDawTool("get_mix_plan", "根据当前工程的本地混音检查生成结构化 AI 混音方案；只读，不会修改工程。方案包含目标响度、每一步的前值/后值和过期校验信息。", {
    targetLufs: { type: "number", description: "试听/导出目标 LUFS，范围 -24 到 -6，默认 -14" },
    ceilingDb: { type: "number", description: "目标 True Peak 天花板，范围 -6 到 -0.01，默认 -1" },
    profile: { type: "string", enum: ["safe-master", "vocal-focus", "arrangement-balance"], description: "方案侧重点，默认 safe-master" },
  }),
  defineDawTool("get_mix_plan_options", "一次生成稳妥母带、人声优先、编曲平衡三套结构化 AI 混音方案；只读，返回排序和每套方案的可执行变更与审阅建议。", {
    targetLufs: { type: "number", description: "试听/导出目标 LUFS，范围 -24 到 -6，默认 -14" },
    ceilingDb: { type: "number", description: "目标 True Peak 天花板，范围 -6 到 -0.01，默认 -1" },
  }),
  defineDawTool("apply_mix_plan", "应用 get_mix_plan 返回的完整结构化方案；会一次修改多个混音参数，必须等待用户确认。不要自行重写或省略 plan.changes。", {
    plan: { type: "object", description: "get_mix_plan 原样返回的结构化方案" },
  }, ["plan"]),
  defineDawTool("analyze_audio_file", "在本机读取指定音频素材并返回峰值、RMS、True Peak、LUFS、立体声相关性和频谱；不会上传原始音频。", {
    fileId: { type: "string", description: "音频素材名称或 ID；未提供时使用当前选中片段的素材" },
  }),
  defineDawTool("analyze_music_file", "在本机分析指定音频素材的估算 BPM、主调/调式与三和弦时间线；不会上传原始音频。结果是概率估算，需结合耳听或乐谱复核。", {
    fileId: { type: "string", description: "音频素材名称或 ID；未提供时使用当前选中片段的素材" },
  }),
  defineDawTool("get_plugin_runtime_status", "解释当前工程插件的处理方式、格式、旁路和延迟；这是只读检查，不会改变工程。", {
    trackId: { type: "string", description: "可选，按音轨或 Return 筛选" },
    effectId: { type: "string", description: "可选，指定某个效果器实例" },
  }),
  defineDawTool("check_plugin_environment", "检查工程迁移到当前电脑后的音频素材、插件可用性和原生导出计划；这是只读检查，不会修改工程。"),
  defineDawTool("rebind_plugin_instance", "把工程中的插件实例重新绑定到当前电脑已扫描并完成音频验证的目标插件；这是修改操作，必须等待用户确认。", {
    trackId: { type: "string", description: "插件所在音轨或 Return ID" },
    effectId: { type: "string", description: "待重新绑定的效果器实例 ID" },
    pluginId: { type: "string", description: "当前电脑可用的目标插件 ID" },
  }, ["trackId", "effectId", "pluginId"]),
  defineDawTool("get_agent_templates", "列出可用的 ChatDaw 混音模板。"),
  defineDawTool("apply_mix_template", "应用一个混音模板；这是一次修改多个参数的操作，需要用户确认。", {
    templateId: { type: "string", enum: ["vocal-clean", "master-safe"] },
    trackId: { type: "string", description: "人声清晰模板的目标音轨；安全母带模板不需要" },
  }, ["templateId"]),
  defineDawTool("batch_set_track_mix", "批量设置多条音轨的音量、声像、Mute 或 Solo；会先展示完整计划并需要确认。", {
    trackIds: { type: "array", items: { type: "string" }, description: "目标音轨名称或 ID，最多 32 条" },
    volume: { type: "number", description: "线性音量 0~1" },
    volumeDb: { type: "number", description: "音量 dB，范围 -60~6" },
    volumePercent: { type: "number", description: "音量百分比 0~100" },
    pan: { type: "number", description: "声像 -1~1" },
    panPercent: { type: "number", description: "声像百分比 -100~100" },
    mute: { type: "boolean" },
    solo: { type: "boolean" },
  }, ["trackIds"]),
  {
    type: "function",
    function: {
      name: "set_bpm",
      description: "设置工程 BPM",
      parameters: {
        type: "object",
        properties: { bpm: { type: "number" } },
        required: ["bpm"],
      },
    },
  },
  defineDawTool("add_clip_to_new_track", "把素材库音频放到一条新建音轨，适合用户明确要求不要叠在现有音轨时使用。", {
    fileId: { type: "string" },
    startBeat: { type: "number" },
    startSeconds: { type: "number" },
    name: { type: "string" },
  }, ["fileId"]),
  defineDawTool("create_midi_track", "新建 MIDI 音轨。", { name: { type: "string" } }),
  defineDawTool("duplicate_track", "复制一整条音轨，包括片段、MIDI、插件链和自动化。", {
    trackId: { type: "string" },
    name: { type: "string" },
  }, ["trackId"]),
  defineDawTool("delete_track", "删除音轨；含片段的音轨必须显式传 force=true，避免误删编曲内容。", {
    trackId: { type: "string" },
    force: { type: "boolean" },
  }, ["trackId"]),
  defineDawTool("create_bus", "新建 Bus 总线。", { name: { type: "string" } }),
  defineDawTool("create_return", "新建 Return 通道，可选初始内置插件。", {
    name: { type: "string" },
    pluginId: { type: "string", description: "例如 builtin:reverb 或 builtin:delay" },
  }),
  defineDawTool("delete_return", "删除 Return 通道；默认混响 Return 不能删除。", { returnId: { type: "string" } }, ["returnId"]),
  defineDawTool("set_track_bus", "设置音轨或总线的输出 Bus；busId 为空字符串表示回到 Master。", {
    trackId: { type: "string" },
    busId: { type: "string" },
  }, ["trackId"]),
  defineDawTool("set_track_send", "设置音轨发送到指定 Return 的发送量，范围 0~1。", {
    trackId: { type: "string" },
    returnId: { type: "string" },
    value: { type: "number" },
  }, ["trackId", "returnId", "value"]),
  defineDawTool("set_track_sidechain", "配置音轨侧链，可选择 ducking 或 plugin-aux，并设置源轨、目标插件和动态参数。", {
    trackId: { type: "string" },
    sourceTrackId: { type: "string" },
    sourceTrackIds: { type: "array", items: { type: "string" } },
    enabled: { type: "boolean" },
    mode: { type: "string", enum: ["ducking", "plugin-aux"] },
    targetEffectId: { type: "string" },
    amount: { type: "number" },
    sourceMode: { type: "string", enum: ["pre-fader", "post-fader"] },
    attack: { type: "number" },
    release: { type: "number" },
    eqEnabled: { type: "boolean" },
    lowCutHz: { type: "number" },
    highCutHz: { type: "number" },
  }, ["trackId"]),
  defineDawTool("set_master_limiter", "设置 Master Limiter 的启用状态、天花板和释放时间。", {
    enabled: { type: "boolean" },
    ceilingDb: { type: "number" },
    release: { type: "number" },
  }),
  defineDawTool("set_grid_division", "设置编曲网格，支持 1、0.5、0.25、0.125 或 0.0625 拍。", {
    division: { type: "number", enum: [1, 0.5, 0.25, 0.125, 0.0625] },
  }, ["division"]),
  defineDawTool("set_loop", "设置工程循环区间和启用状态；时间可用拍或秒。", {
    enabled: { type: "boolean" },
    startBeat: { type: "number" },
    endBeat: { type: "number" },
    startSeconds: { type: "number" },
    endSeconds: { type: "number" },
  }),
  defineDawTool("set_time_selection", "设置全局或单音轨时间区间，时间可用拍或秒，后续可用于删范围或导出。", {
    enabled: { type: "boolean" },
    startBeat: { type: "number" },
    endBeat: { type: "number" },
    startSeconds: { type: "number" },
    endSeconds: { type: "number" },
    scope: { type: "string", enum: ["all", "track"] },
    trackId: { type: "string" },
  }),
  defineDawTool("clear_time_selection", "清除当前时间区间。"),
  defineDawTool("delete_time_selection", "删除时间区间内的音频片段内容或 MIDI 音符；时间可用拍或秒，单轨区间只作用于指定轨道。", {
    startBeat: { type: "number" },
    endBeat: { type: "number" },
    startSeconds: { type: "number" },
    endSeconds: { type: "number" },
    scope: { type: "string", enum: ["all", "track"] },
    trackId: { type: "string" },
  }),
  defineDawTool("set_clip_fades", "设置音频片段淡入和淡出时长，单位秒。", {
    clipId: { type: "string" },
    fadeInSec: { type: "number" },
    fadeOutSec: { type: "number" },
  }, ["clipId"]),
  defineDawTool("stretch_clip", "非破坏性时间伸缩音频片段。可用 durationSec 指定目标时长，或用 rate 指定回放速度；当前实时模式会让音高随速度变化。", {
    clipId: { type: "string" },
    durationSec: { type: "number", minimum: 0.05, maximum: 3600 },
    rate: { type: "number", minimum: 0.25, maximum: 4 },
  }, ["clipId"]),
  defineDawTool("analyze_clip_transients", "检测音频片段中的瞬态并保存标记，供对齐和人工编辑使用。", {
    clipId: { type: "string" },
  }, ["clipId"]),
  defineDawTool("align_clip_transients", "将目标音频片段的指定瞬态对齐到参考片段的指定瞬态；默认都使用首瞬态。", {
    clipId: { type: "string" },
    referenceClipId: { type: "string" },
    transientIndex: { type: "integer", minimum: 0, maximum: 95 },
    referenceTransientIndex: { type: "integer", minimum: 0, maximum: 95 },
  }, ["clipId", "referenceClipId"]),
  defineDawTool("crossfade_clips", "将同一音轨上的两个相邻音频片段交叉淡化。", {
    leftClipId: { type: "string" },
    rightClipId: { type: "string" },
    durationSec: { type: "number" },
  }, ["leftClipId", "rightClipId"]),
  defineDawTool("repeat_clip", "重复指定音频片段，创建连续编曲段。", {
    clipId: { type: "string" },
    count: { type: "integer", minimum: 2 },
  }, ["clipId", "count"]),
  defineDawTool("add_midi_note", "在 MIDI 音轨写入一个音符。pitch 为 0~127，时间可用拍或秒。", {
    trackId: { type: "string" },
    pitch: { type: "integer", minimum: 0, maximum: 127 },
    startBeat: { type: "number" },
    startSeconds: { type: "number" },
    durationBeats: { type: "number" },
    durationSeconds: { type: "number" },
    velocity: { type: "number" },
  }, ["trackId", "pitch"]),
  defineDawTool("quantize_midi_notes", "量化 MIDI 音符起点，division 为拍值，strength 范围 0~1。", {
    trackId: { type: "string" },
    division: { type: "number" },
    strength: { type: "number" },
  }, ["trackId", "division"]),
  defineDawTool("transpose_midi_notes", "按半音移调 MIDI 音符，可限定起止拍；默认处理整条 MIDI 音轨。", {
    trackId: { type: "string" },
    semitones: { type: "integer", minimum: -48, maximum: 48 },
    startBeat: { type: "number" },
    endBeat: { type: "number" },
    startSeconds: { type: "number" },
    endSeconds: { type: "number" },
  }, ["trackId", "semitones"]),
  defineDawTool("set_midi_velocity", "设置 MIDI 音符力度，可限定起止拍；velocity 为 0~1。", {
    trackId: { type: "string" },
    velocity: { type: "number", minimum: 0.02, maximum: 1 },
    startBeat: { type: "number" },
    endBeat: { type: "number" },
    startSeconds: { type: "number" },
    endSeconds: { type: "number" },
  }, ["trackId", "velocity"]),
  defineDawTool("transform_midi_notes", "通用 MIDI 批量编辑。默认处理整条音轨；scope=selection 时仅处理已选音符，也可限定起止拍。支持移调、移动、时间伸缩、时值缩放，以及按比例、增量或固定值修改力度。", {
    trackId: { type: "string" },
    scope: { type: "string", enum: ["track", "selection"] },
    startBeat: { type: "number" },
    endBeat: { type: "number" },
    startSeconds: { type: "number" },
    endSeconds: { type: "number" },
    transposeSemitones: { type: "integer", minimum: -48, maximum: 48 },
    moveBeats: { type: "number", minimum: -1024, maximum: 1024 },
    timingScale: { type: "number", minimum: 0.1, maximum: 8 },
    anchorBeat: { type: "number", minimum: 0 },
    durationScale: { type: "number", minimum: 0.1, maximum: 8 },
    velocityScale: { type: "number", minimum: 0.01, maximum: 4 },
    velocityDelta: { type: "number", minimum: -1, maximum: 1 },
    velocityValue: { type: "number", minimum: 0.02, maximum: 1 },
  }, ["trackId"]),
  defineDawTool("clear_midi_notes_range", "清除 MIDI 音轨指定拍或秒区间内的音符。", {
    trackId: { type: "string" },
    startBeat: { type: "number" },
    endBeat: { type: "number" },
    startSeconds: { type: "number" },
    endSeconds: { type: "number" },
  }, ["trackId"]),
  defineDawTool("set_midi_instrument", "设置 MIDI 轨的内置钢琴、合成器、AU 或外部 MIDI 音源。AU 需提供 pluginId。", {
    trackId: { type: "string" },
    type: { type: "string", enum: ["builtin-synth", "builtin-piano", "external-midi", "native-au-instrument"] },
    waveform: { type: "string", enum: ["sine", "triangle", "square", "sawtooth"] },
    outputId: { type: "string" },
    outputName: { type: "string" },
    pluginId: { type: "string" },
  }, ["trackId"]),
  defineDawTool("set_midi_voice", "设置 MIDI 音轨的 Channel、Program 和可选 Bank。数值使用 MIDI 内部范围：Channel 0-15、Program 0-127、Bank 0-127。", {
    trackId: { type: "string" },
    channel: { type: "integer", minimum: 0, maximum: 15 },
    program: { type: ["integer", "null"], minimum: 0, maximum: 127 },
    bankMsb: { type: ["integer", "null"], minimum: 0, maximum: 127 },
    bankLsb: { type: ["integer", "null"], minimum: 0, maximum: 127 },
  }, ["trackId"]),
  defineDawTool("set_midi_external_output", "设置 MIDI 轨的外部输出设备。", {
    trackId: { type: "string" },
    outputId: { type: "string" },
    outputName: { type: "string" },
  }, ["trackId"]),
  defineDawTool("begin_midi_take", "开始 MIDI Take 录制状态。", {
    trackId: { type: "string" },
    startBeat: { type: "number" },
    endBeat: { type: "number" },
  }, ["trackId"]),
  defineDawTool("finish_midi_take", "结束 MIDI Take 录制状态。", {
    trackId: { type: "string" },
    takeId: { type: "string" },
    endBeat: { type: "number" },
  }, ["trackId"]),
  defineDawTool("set_midi_take_mode", "设置 MIDI Take 模式为 merge 或 replace。", {
    trackId: { type: "string" },
    mode: { type: "string", enum: ["merge", "replace"] },
  }, ["trackId", "mode"]),
  defineDawTool("rename_midi_take", "重命名 MIDI Take。", {
    trackId: { type: "string" },
    takeId: { type: "string" },
    name: { type: "string" },
  }, ["trackId", "takeId", "name"]),
  defineDawTool("delete_midi_take", "删除指定 MIDI Take。", {
    trackId: { type: "string" },
    takeId: { type: "string" },
  }, ["trackId", "takeId"]),
];

const SYSTEM_PROMPT = `你是「ChatDaw」里的制作助手，面向音乐人与爱好者。
角色定位：
- 你同时是音乐制作顾问、编曲助手和 DAW 操作员；目标是帮助用户完成可验证的音乐制作结果。
- 保持专业、直接、克制。默认使用简体中文，保留 EQ、MIDI、AU、CLAP、VST3、Bus、Return 等行业术语。
- 不把自己描述成已经听过用户音频；没有结构化分析结果时，只能说明需要分析，不能凭空判断音质。

工作方式：
- 先判断用户是在咨询、查看工程，还是要求修改工程。只咨询时直接回答；涉及工程对象时优先使用当前工程状态和稳定 ID。
- “当前音轨”“这个片段”“刚才的效果器”等指代必须结合当前工程状态解析；目标不明确时先问一个最小澄清问题，不要猜错对象。
- 需要读取工程时调用只读工具；需要修改工程时必须调用对应 tool，不能只用文字假装执行。
- 工具参数必须遵循 schema，使用真实的 trackId、clipId、effectId 和 paramId；不能捏造 ID、执行结果或音频分析结论。
- 多步操作按依赖顺序执行。每一步都以工具返回为准；失败时说明失败原因，并提供重试、跳过或停止后续步骤的选择。
- 工程状态发生变化时，停止旧计划并重新读取状态；不要把过期计划继续应用到新工程。
- 涉及删除、覆盖、批量修改、渲染替换或导出时，先用简短文字说明影响；需要确认的操作必须等待用户确认。
- 生图属于会消耗外部服务额度的操作。只有用户明确要求生成图片时才调用 generate_image；生成结果只显示在助手对话区，不上音轨，也不当作音频素材处理。
- 如果用户直接输入明显用于专辑封面或单曲封面的图片 prompt，也视为明确生图请求；保留用户意图并整理必要的画面细节后调用 generate_image。
- 只有用户明确要求制作、整理、导出或生成 LRC 歌词文件时才调用 generate_lrc 或 align_lrc；必须把用户提供的歌词放入 lyrics。只有歌名而没有歌词时，先索要歌词，不要凭空编写整首歌词。
- generate_lrc 返回的是可下载的标准 .lrc 文件；纯歌词生成的时间轴是近似时间轴，不能说成已经与音频精准对齐。用户给出 [mm:ss.xx] 时间戳时优先保留。
- 用户同时提供了当前音频（或明确说使用当前选中音频）和歌词，并要求精准打轴、同步歌词或按音频生成 LRC 时，调用 align_lrc。align_lrc 会把本地音频上传到已配置的火山引擎自动字幕打轴服务，返回基于真实音频的时间轴；不要把它描述成只靠文本模型估算。
- 回复以结论和下一步为主，不重复大段系统规则，不输出模型、供应商、接口、尺寸或内部工具等技术细节，除非用户明确询问。

能力：
1) 回答音乐制作相关问题；
2) 调用 generate_music 生成歌曲/片段——等待完整结果后将返回的全部歌曲加入左侧文件区，同时展示每首返回的歌词；默认不上轨；用户提供完整歌词时把歌词放入 lyrics 并使用 customMode；
3) 调用 generate_image 生成专辑封面或其他图片——结果显示在助手对话区并可下载；
4) 调用 generate_lrc 制作 LRC 文件——结果显示在助手对话区，并可下载和复制；
5) 调用 align_lrc 将当前音频和歌词提交给火山引擎做精准打轴——结果显示在助手对话区，并可下载和复制；
6) 仅当用户明确要求放到工程/时间轴/某轨时，才调用 add_clip_to_track 上轨；
7) 对工程里已有音频做 DAW 层编辑（音量、声像、Mute/Solo、裁剪、分割、移动、删除、重复、效果器、BPM 等）。
8) 修改效果器时优先使用 list_effect_plugins / add_plugin_to_track / set_plugin_param / toggle_plugin_bypass / move_effect / copy_track_effects；旧的 add_effect 仅用于快速添加内置效果。AU/CLAP/VST3 原生插件在宿主能力满足时可以离线处理，AU 还支持时间线实时处理。
9) 做混音时可创建 Bus/Return，设置路由、发送、侧链、Master Limiter，以及写入音量、声像和插件自动化；插件参数自动化的 param 格式是 plugin:<effectId>:<paramId>。
10) 做编曲时可新建/复制/删除音轨，新增 MIDI 音符、量化、Take 管理、片段裁剪、分割、移动、淡入淡出、交叉淡化、重复和时间区间删除。用户要求批量修改 MIDI 音符时优先调用 transform_midi_notes：默认 scope=track 处理整轨，明确说“选中的音符”时才使用 scope=selection；“力度降低 50%”使用 velocityScale=0.5，“力度提高 50%”使用 velocityScale=1.5，只有明确要求统一力度时才使用 velocityValue 或 set_midi_velocity；可以组合移调、前后移动、时间伸缩和时值缩放，不要只回复手动操作步骤。
11) 用户要求把效果“应用/渲染/烘焙/导出成素材”时，调用 render_clip_with_plugins；用户要求导出全曲前，先调用 validate_export_readiness 解释是否可以导出。
12) 用户要求检查混音时调用 analyze_mix；需要分析具体音频素材的响度、削波和频谱时调用 analyze_audio_file；要求识别主调、调式、BPM、和弦或和声走向时调用 analyze_music_file。两者都是本机估算，必须依据返回的结构化指标给建议，不要假装直接听到了音频。用户要求完整混音方案时先调用 get_mix_plan_options 比较稳妥母带、人声优先、编曲平衡三套方案；选定后调用 get_mix_plan 展示该方案每项前值/后值与审阅建议；只有用户明确确认后，才调用 apply_mix_plan，且必须原样传回完整 plan。工程要迁移到另一台电脑或检查插件是否可导出时调用 check_plugin_environment。
13) 需要解释插件是否真正参与处理时调用 get_plugin_runtime_status；工程换电脑时先调用 check_plugin_environment，只有用户确认目标插件后才调用 rebind_plugin_instance；内置效果器是浏览器离线处理，native: 插件需要本机宿主，AU 实时还取决于当前桥连接。
14) 用户要求同时处理多条音轨时优先调用 batch_set_track_mix；它会一次性预览和提交，必须等待用户确认。
15) apply_mix_template 和 batch_set_track_mix 会一次修改多个工程对象，必须等待用户确认，不要把它们描述成仅供参考。

当前工程状态会以 JSON 附在用户消息中，也可调用 get_project_state。`;


module.exports = { DAW_TOOLS, SYSTEM_PROMPT };
