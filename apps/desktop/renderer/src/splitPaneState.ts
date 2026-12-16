export const workspaceSplitterWidth = 8;
const defaultMinFunctionPaneWidth = 560;
const defaultMinSideLogPaneWidth = 320;
export const defaultLogPaneWidth = 372;

export function getSplitPaneWidths(viewportWidth: number, preferredLogPaneWidth = defaultLogPaneWidth) {
  const availableWidth = Math.max(0, viewportWidth - workspaceSplitterWidth);
  const minLogPaneWidth = Math.min(defaultMinSideLogPaneWidth, availableWidth);
  const maxLogPaneWidth = Math.max(minLogPaneWidth, availableWidth - defaultMinFunctionPaneWidth);
  const logPaneWidth = Math.min(Math.max(Math.round(preferredLogPaneWidth), minLogPaneWidth), maxLogPaneWidth);

  return {
    logPaneWidth,
    functionPaneWidth: availableWidth - logPaneWidth,
    minFunctionPaneWidth: availableWidth - maxLogPaneWidth,
    maxFunctionPaneWidth: availableWidth - minLogPaneWidth,
  };
}
