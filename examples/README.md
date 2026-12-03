# 四小节副歌 / Four-bar chorus

[下载示例工程 / Example project](four-bar-chorus.chatdaw.json)

工程包含两条合成拨弦音轨、钢琴 MIDI、和弦与段落标记。录入的音频由本包脚本在本地合成，不使用外部歌曲、人声录音或在线生成服务。示例中的钢琴选用了 ChatDaw 附带的钢琴音色，未把钢琴采样嵌进工程文件。

1. 先备份当前工程，再在 ChatDaw 中选择「工程 → 导入工程」，打开示例文件。
2. 播放并调整两条音轨的音量，或在钢琴卷帘里编辑音高、时值和力度。
3. 如果已配置并验证文本助手，可以选中几枚音符，输入「将选中音符的力度降低 50%，保留强弱关系」，核对计划后再确认。此步骤需要自己的服务账号；手动编辑不需要。
4. 使用「导出工程」另存修改后的版本，或分别导出 WAV 和 MIDI。

The example includes two synthesized pluck tracks and an editable piano MIDI part. Back up the current project before importing the file. Use the piano roll to edit the notes manually, or ask a configured assistant to reduce selected-note velocities by 50% while preserving their relative differences. Review the plan before confirming.

要重新生成一份独立副本，在项目根目录执行：

```sh
node examples/build-chorus.mjs ./my-chorus.chatdaw.json
```
