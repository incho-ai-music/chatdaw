import { createPianoRollView } from "./view.js";
import { bindPianoRoll } from "./controller.js";

const mounted = new WeakMap();

export function createPianoRoll(options) {
  const { panel } = options;
  if (!panel) throw new Error("钢琴卷帘容器不存在");
  mounted.get(panel)?.dispose();
  const view = createPianoRollView(options);
  const unbind = bindPianoRoll({ ...options, view });
  let disposed = false;
  const component = {
    render: (...args) => { if (!disposed) view.render(...args); },
    setView: (...args) => { if (!disposed) view.setView(...args); },
    zoom: (...args) => { if (!disposed) view.zoom(...args); },
    updatePlayback: (...args) => { if (!disposed) view.updatePlayback(...args); },
    dispose() {
      if (disposed) return;
      disposed = true;
      unbind();
      view.dispose();
      panel.innerHTML = "";
      panel.hidden = true;
      if (mounted.get(panel) === component) mounted.delete(panel);
    },
  };
  mounted.set(panel, component);
  return component;
}
