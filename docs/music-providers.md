# 音乐模型接口

「音乐模型」仅保存一个当前使用的服务。填写下表中的 HTTPS API 地址及对应服务的 API Key；模型名可空。填写的是 API 地址，不是网站首页。候选版已通过本地模拟验收，没有用真实付费账户逐家验证。

| 接口 | API 地址 | 默认模型 | 输出方式 |
|---|---|---|---|
| [音潮开放平台](https://platform.yinchaoyongxian.com/docs/guides/prompt-generate) | `https://open.yinchaoyongxian.com/api/v1` | `v4.5` | 普通生歌：提交后查询，收齐两首后导入。 |
| [SunoAPI.org 网关](https://docs.sunoapi.org/suno-api/generate-music) | `https://api.sunoapi.org/api/v1` 或文档示例地址 `https://apibox.erweima.ai/api/v1` | `V6` | 以网关任务号查询，收齐结果后导入；不等同于 Suno 官网或其他中转站。 |
| [MiniMax 音乐 API](https://platform.minimax.io/docs/api-reference/music-generation) | `https://api.minimax.io/v1` 或 `https://api.minimaxi.com/v1` | `music-3.0` | 等同一个生成请求返回一首歌，不额外轮询。需要已有音乐 API 权限；详见 [MiniMax 开通限制](https://platform.minimax.io/docs/guides/music-generation)。 |

已有 Suno 网关配置在没保存新设置时沿用旧 Key、模型和回调地址；仅保存新的当前配置不会改写 `proxy/.env`。旧版双表单留下的配置仅在没有既有环境配置时选取最近保存的一份。

音频结果只允许从该任务已记录的 HTTPS 下载地址取得，当前限可从公网 IPv4 访问的 MP3，单首上限 40 MiB。下载地址过期时，请到原服务核对，不会自动重新生成。异步任务未完成时更换 Key 或地址，恢复查询须填回之前的地址与 Key。Reference、Extend 与未知协议不在本版范围。

## 扩展一个服务

在 `proxy/modules/music/adapters.js` 的适配器表添加固定 HTTPS 源、可识别路径、默认模型，以及以下方法，不需要修改配置界面或助手：

- `prepare(input, config)`：把用户确认过的创作要求转成请求体；不支持的参数应在提交前拦截。
- `submit({ json, body, requestId, input })`：使用注入的 `json` 调用固定接口。异步服务返回 `{ taskId }`；同步服务还返回 `tracks`。同一任务不能重发。
- `status({ json, taskId })`：仅异步服务需要。返回正在处理的 `{}`、失败的 `{ failed: true }` 或完成的 `{ tracks }`。每条结果带唯一的 `id` 和 `audio_url`，可选标题、歌词和风格。

参考同一文件内的现有适配器。无需真实 Key 即可回归：在 `proxy/` 安装依赖后运行 `npm run test:music`。新增适配前应补相应响应样例和测试，至少覆盖成功、提交结果不明、重复请求与下载。真实账户验收另行进行。
