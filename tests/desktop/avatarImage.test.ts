import { localImageSrc } from '../../apps/desktop/renderer/src/avatarImage';

describe('local avatar image URLs', () => {
  it('preserves reserved characters as part of the path', () => {
    const url = new URL(localImageSrc('/Library/Actor #1/portrait?large%.png'));
    expect(url.hash).toBe('');
    expect(url.search).toBe('');
    expect(decodeURIComponent(url.pathname)).toBe('/Library/Actor #1/portrait?large%.png');
  });

  it('recognizes Windows drive paths', () => {
    expect(localImageSrc('D:\\Media\\Actor #1.png')).toBe('file:///D:/Media/Actor%20%231.png');
  });
});
