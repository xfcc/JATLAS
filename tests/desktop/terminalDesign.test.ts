import { terminalProgressBar } from '../../apps/desktop/renderer/src/terminalDesign';

describe('terminal design helpers', () => {
  it('renders progress as a fixed-width character bar', () => {
    expect(terminalProgressBar(3, 6, 10)).toBe('[|||||.....]');
    expect(terminalProgressBar(10, 5, 8)).toBe('[||||||||]');
    expect(terminalProgressBar(0, 0, 6)).toBe('[......]');
  });
});
