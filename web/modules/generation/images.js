import { checkTask } from "./task-control.js";

export async function generateImageViaProxy({ prompt, size = "1024x1024" } = {}, options = {}) {
  checkTask(options);
  const resp = await fetch("/api/image/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: options.signal,
    body: JSON.stringify({ prompt, size }),
  });
  const data = await resp.json().catch(() => ({}));
  checkTask(options);
  if (!resp.ok) throw new Error(data.error || "图片生成失败");
  if (!data.imageBase64) throw new Error("生图接口未返回图片数据");
  return {
    ...data,
    imageDataUri: `data:${data.mimeType || "image/png"};base64,${data.imageBase64}`,
  };
}
