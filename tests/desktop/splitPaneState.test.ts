import {
  clampLogPaneHeight,
  defaultLogPaneHeight,
  getSplitPaneWidths,
} from '../../apps/desktop/renderer/src/splitPaneState';

describe('split pane state', () => {
  it('uses a stable default log height that fits normal desktop windows', () => {
    expect(defaultLogPaneHeight({ viewportHeight: 900 })).toBe(300);
  });

  it('keeps the log pane above its minimum height while dragging upward', () => {
    expect(clampLogPaneHeight(90, { viewportHeight: 900 })).toBe(180);
  });

  it('keeps enough height for the operation pane while dragging downward', () => {
    expect(clampLogPaneHeight(640, { viewportHeight: 780, headerHeight: 72 })).toBe(380);
  });

  it('gives all additional window width to the function pane', () => {
    expect(getSplitPaneWidths(1200)).toMatchObject({ functionPaneWidth: 820, logPaneWidth: 372 });
    expect(getSplitPaneWidths(1600)).toMatchObject({ functionPaneWidth: 1220, logPaneWidth: 372 });
  });

  it('fits a user-adjusted log width in a small window and restores it when there is room', () => {
    expect(getSplitPaneWidths(960, 600)).toMatchObject({ functionPaneWidth: 560, logPaneWidth: 392 });
    expect(getSplitPaneWidths(1280, 600)).toMatchObject({ functionPaneWidth: 672, logPaneWidth: 600 });
  });

  it('keeps enough width for the log pane while dragging right', () => {
    expect(getSplitPaneWidths(1100, 190)).toMatchObject({ functionPaneWidth: 772, logPaneWidth: 320 });
  });
});
