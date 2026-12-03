# 安全问题报告

## 如何报告

涉及密钥泄露、用户工程数据丢失、恶意文件、未授权访问或其他安全问题时，请不要在公开 Issue 中发布可直接利用的细节、密钥、用户工程或个人资料。

请在 ChatDaw 的 GitHub 仓库进入 **Security → Advisories → Report a vulnerability**，提交私密报告。仅当该入口已启用时才使用；若入口暂不可用，请不要把安全细节改发到公开 Issue。

报告中可说明影响版本、问题现象、必要的复现步骤和潜在影响。确认材料不包含有效密钥或未经授权的音频；收到回复前不要公开其他用户可能受影响的信息。

## 如果密钥已经泄露

立即到相应服务平台撤销或轮换密钥，检查调用记录和额度。仅删除仓库中的文件或修改聊天记录，不代表泄露的密钥已经失效。

## 当前边界

ChatDaw 本地服务不应直接暴露到公网。安全报告不等同于兼容性或修复时限承诺。

## English

Use the repository's **Security → Advisories → Report a vulnerability** form for private reports when available. Do not put security details, API keys, projects, or user data in a public issue. If a key has been disclosed, revoke or rotate it at the provider.
