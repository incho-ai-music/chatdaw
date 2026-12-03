import { listRecoverableMusicJobs, subscribeMusicGenerationJobs } from "../editing/commands.js";

export function initMusicRecovery(store, log, { resume, restart, isBusy }) {
  const panel = document.createElement("details");
  panel.className = "agent-music-recovery";
  log.before(panel);
  const labels = { prepared: "待提交", submitting: "提交待核对", polling: "生成中", downloading: "待交付", paused: "已中断，可续接" };
  function render() {
    panel.replaceChildren();
    let jobs;
    try { jobs = listRecoverableMusicJobs(store); }
    catch (error) {
      panel.hidden = false;
      const summary = document.createElement("summary"); summary.textContent = "音乐任务记录不可读";
      const detail = document.createElement("p"); detail.textContent = error.message;
      panel.append(summary, detail); return;
    }
    panel.hidden = !jobs.length;
    if (!jobs.length) return;
    const summary = document.createElement("summary"); summary.textContent = `未完成的音乐任务 · ${jobs.length}`;
    panel.append(summary);
    for (const job of jobs) {
      const row = document.createElement("div"); row.className = "agent-music-job"; row.dataset.requestId = job.requestId;
      const title = document.createElement("strong"); title.textContent = job.input.title || job.input.prompt.slice(0, 60);
      const status = document.createElement("span"); status.textContent = labels[job.state] || "待核对";
      const identity = document.createElement("small"); identity.textContent = `请求 ${job.requestId}`;
      const error = document.createElement("p"); error.textContent = job.error || "";
      const button = document.createElement("button"); button.type = "button"; button.textContent = "继续原任务";
      button.dataset.action = "resume-music"; button.disabled = isBusy();
      button.addEventListener("click", () => { if (!isBusy()) void resume(job.requestId); });
      row.append(title, status, identity, error, button); panel.append(row);
      if (job.state === "paused") {
        const create = document.createElement("button"); create.type = "button";
        create.textContent = "另建一次创作"; create.dataset.action = "restart-music"; create.disabled = isBusy();
        create.addEventListener("click", () => {
          if (!isBusy() && window.confirm("原任务可能仍在生成或已经计费。另建一次创作可能再次消耗额度；原任务记录仍会保留。确认继续吗？")) void restart(job.requestId);
        });
        row.append(create);
      }
    }
  }
  store.subscribe(render);
  subscribeMusicGenerationJobs(render);
  window.addEventListener("storage", render);
  render();
  return { render };
}
