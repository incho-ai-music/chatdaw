export function describeServices(health, scan = {}) {
  const services = health.services || {};
  const checks = [
    ["AU 音频", services.native?.connected && services.native?.audioReady],
    ["AU 界面", services.gui?.connected && services.gui?.guiReady],
    ["CLAP", services.clap?.connected && services.clap?.audioReady],
    ["VST3", services.vst3?.connected && services.vst3?.audioReady],
    ["音频回传", services.audioReturn?.connected && services.audioReturn?.audioReady],
  ];
  const missing = checks.filter(([, ready]) => !ready).map(([name]) => name);
  const ready = health.ok === true;
  const nativeReady = missing.length === 0;
  const details = [
    ready ? "基础编辑、内置音源与内置效果器服务可用" : "基础服务未就绪",
    `文本助手：${health.textAssistant ? "已配置（未校验上游）" : "未配置"}`,
    `音乐模型：${health.musicModel ? "已配置（未验证）" : "未配置"}`,
    `火山 LRC ${health.lrcAlignment ? "已配置（未校验上游）" : "未配置"}`,
    scan.pending ? "插件后台扫描中" : scan.error ? `插件扫描：${scan.error}` : `本机插件 ${scan.plugins?.length || 0}`,
    ...checks.map(([name, connected]) => `${name}${connected ? "宿主就绪" : "未就绪"}`),
    "原生宿主为可选服务；未就绪时不能使用对应插件，点击可重试启动",
  ];
  return { ready, nativeReady, missing, label: ready ? nativeReady ? "系统服务就绪" : "基础服务就绪" : "基础服务异常", details };
}
