const TYPE_LABELS = {
  info: "提示",
  success: "完成",
  error: "错误",
};

export function notify(message, options = {}) {
  const { type = "info", timeout = 2800 } = options;
  const root = getToastRoot();
  const item = document.createElement("button");
  item.type = "button";
  item.className = `toast ${type}`;
  item.setAttribute("aria-label", "关闭通知");
  item.innerHTML = `
    <span class="toast-type">${TYPE_LABELS[type] || TYPE_LABELS.info}</span>
    <span class="toast-message">${escapeHtml(message)}</span>
  `;
  item.addEventListener("click", () => dismiss(item));
  root.appendChild(item);
  requestAnimationFrame(() => item.classList.add("show"));

  if (timeout > 0) {
    window.setTimeout(() => dismiss(item), timeout);
  }
}

export function notifyInfo(message, timeout) {
  notify(message, { type: "info", timeout });
}

export function notifySuccess(message, timeout) {
  notify(message, { type: "success", timeout });
}

export function notifyError(message, timeout = 4200) {
  notify(message, { type: "error", timeout });
}

function getToastRoot() {
  let root = document.getElementById("toast-root");
  if (!root) {
    root = document.createElement("div");
    root.id = "toast-root";
    root.className = "toast-root";
    root.setAttribute("aria-live", "polite");
    root.setAttribute("aria-atomic", "true");
    document.body.appendChild(root);
  }
  return root;
}

function dismiss(item) {
  if (!item || item.dataset.closing) return;
  item.dataset.closing = "true";
  item.classList.remove("show");
  window.setTimeout(() => item.remove(), 180);
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
