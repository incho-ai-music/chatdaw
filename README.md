# ChatDaw

<img src="docs/media/chatdaw-banner.png" alt="ChatDaw 品牌横幅" width="420">

[中文](README.md) · [English](README.en.md)

**用对话编辑音乐工程，修改前先看计划。**

ChatDaw 是一款面向 Apple Silicon Mac 的对话式数字音频工作站（DAW）。你可以在同一个工程里剪音频、编 MIDI、做混音，也可以用自然语言批量编辑。助手会先列出要改的对象和操作，确认后再执行。基础编辑不需要 API Key。

**[下载试用版][download] · [观看 1 分钟项目总览][overview]**

[快速开始](#快速开始) · [四小节副歌示例](examples/README.md) · [发布页][release]

## 项目总览

1 分钟了解 ChatDaw 如何把音频编辑、MIDI 编曲和混音放在同一个工程中。[观看项目总览（1 分钟）][overview]

[<img src="docs/media/overview-cover.jpg" alt="ChatDaw 项目总览视频封面" width="400">][overview]

## 第一次试用：把 MIDI 力度减半

用一句话批量调低选中音符的力度，保留原有的强弱关系。[观看 MIDI 力度调整视频（48 秒）][midi]

[<img src="docs/media/midi-velocity-cover.jpg" alt="ChatDaw MIDI 力度调整视频封面" width="400">][midi]

打开[四小节副歌示例](examples/README.md)，选中四枚音符，输入「把选中的 MIDI 音符力度降低 50%，保留强弱关系。」助手会展示修改的音轨和音符范围，确认后才写入。

![ChatDaw 中的 MIDI 力度调整确认计划](docs/media/midi-plan.png)

| 音符 | 修改前 | 修改后 |
| --- | ---: | ---: |
| 1 | 100 | 50 |
| 2 | 65 | 32 |
| 3 | 81 | 41 |
| 4 | 56 | 28 |

力度减半按 MIDI 整数范围取整，音高和位置不变。以上是候选版实拍；文本模型使用本地模拟响应，音符修改在实际工程中执行。

<details>
<summary>查看选择和修改结果</summary>

[选中音符](docs/media/midi-select.png) · [确认后的界面](docs/media/midi-result.png) · [完整示例工程界面](docs/media/four-bar-chorus.png)

</details>

## 更多演示

### 从哼唱到编曲

把单声部哼唱旋律转成可编辑的 MIDI，再配上和弦和贝斯。[观看视频（50 秒）][humming]

[<img src="docs/media/humming-cover.jpg" alt="ChatDaw 哼唱编曲演示" width="400">][humming]

### 一句话调整三轨混音

降低贝斯音量、把吉他移到右侧，保持主旋律不变。[观看视频（48 秒）][mixing]

[<img src="docs/media/mixing-cover.jpg" alt="ChatDaw 三轨混音演示" width="400">][mixing]

## 快速开始

1. 在 Apple Silicon Mac 安装 Node.js 和 npm，获取并解压发行包。
2. 双击 `启动 ChatDaw.command`。首次安装依赖需要联网。使用启动器打开的本地地址，不要直接双击 `web/index.html`。
3. 通过「工程 → 导入工程」打开示例，或导入自己的音频和 MIDI。需要在线创作时再配置个人服务密钥。

详见[安装与配置](docs/setup.zh.md)。

## 功能与支持

- **本地制作**：多轨音频、钢琴卷帘、MIDI 导入和导出、混音、工程保存、WAV 导出，以及基础音乐分析、单声部哼唱转 MIDI 和伴奏功能。
- **AI 助手**：对话编辑工程。使用兼容 Chat Completions 的文本服务，实际能力取决于模型及账户权限。
- **创作服务**：音乐、封面和 LRC 可按需配置；查看[支持的音乐 API](docs/music-providers.md)。不强制使用音潮。真实线上服务的账号和付费链路未逐一验收。
- **AU / VST3**：本机宿主为可选组件，插件由用户自行安装。未承诺所有插件兼容。
- **诊断**：操作日志最多保留 4 MB，默认留在本机。崩溃报告导出为单行 JSON，可由用户手动附到邮件，不自动上传。

## 关于音潮涌现

ChatDaw 由音潮涌现团队开发和维护。我们研发音乐大模型，也把这些能力做成创作者和开发者能直接使用的工具。

我们做**「音潮」**，是为了让更多人能把灵感做成歌。一段文字、一张图片，或者一段音频，都可以成为创作的起点。生成之后，也可以继续打磨、分享自己的作品。

我们做**「音潮 API 开放平台」**，是为了让开发者不用从头搭建音乐生成能力，就能把歌曲、歌词和纯音乐生成接到自己的产品里。

我们做**「ChatDaw」**，是为了让创作者在有了素材之后，还能按自己的想法把作品做完。副歌要不要重剪，钢琴要不要轻一点，这些决定仍然由你来做。你可以自己编辑，也可以让助手先列出修改计划，确认后再执行。

[音潮官网](https://web.yinchaoyongxian.com/) · [音潮 API 开放平台](https://platform.yinchaoyongxian.com/)

## 参与项目

核心贡献者：[@liuzhongbo97](https://github.com/liuzhongbo97) · [@Zephyrshine](https://github.com/Zephyrshine)

欢迎反馈体验、提出改进和贡献代码。见[参与指南](CONTRIBUTING.md)和[安全反馈](SECURITY.md)。项目发布账号：[yinhcao](https://github.com/yinhcao/)。

## 许可与商业使用

ChatDaw **源码公开，采用《ChatDaw 社区许可证 1.0》**，不是 OSI 定义下的开源许可证。具体授权范围、商业集成营收门槛及须单独授权的情形，以[许可证正文](LICENSE.md)为准。

[商业使用说明](docs/commercial-use.zh.md) · [署名 Notice](Notice) · [第三方声明](THIRD-PARTY-NOTICES.md)

[release]: https://github.com/yinhcao/chatdaw/releases
[download]: https://github.com/yinhcao/chatdaw/releases/download/v5.0.0-rc.2/ChatDaw-v5.0.0-rc.2-macOS-arm64.zip
[overview]: https://github.com/yinhcao/chatdaw/releases/download/v5.0.0-rc.2/chatdaw-overview.mp4
[midi]: https://github.com/yinhcao/chatdaw/releases/download/v5.0.0-rc.2/chatdaw-midi-velocity.mp4
[humming]: https://github.com/yinhcao/chatdaw/releases/download/v5.0.0-rc.2/chatdaw-humming.mp4
[mixing]: https://github.com/yinhcao/chatdaw/releases/download/v5.0.0-rc.2/chatdaw-mixing.mp4
