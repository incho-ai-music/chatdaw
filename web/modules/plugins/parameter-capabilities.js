/** Parameter permissions, independent of the catalog and any running host. */
export function parameterCapability(param) {
  const writable = param?.writable !== false && param?.readOnly !== true;
  const realtime = writable && param?.realtime !== false;
  const automatable = realtime && param?.automatable !== false;
  const reason = !writable
    ? "只读参数，不能手动写入或写入自动化"
    : !automatable
      ? param?.automationReason || "该参数仅支持手动调整，不支持自动化曲线"
      : "";
  return { writable, realtime, automatable, metadataKnown: Boolean(param), reason };
}
