import { resolveStoragePath } from '../../apps/desktop/core/storagePath';

describe('resolveStoragePath', () => {
  const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;

  afterEach(() => {
    Object.defineProperty(process, 'platform', platformDescriptor);
  });

  it('turns a Windows SMB URL into a UNC path', () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });

    expect(resolveStoragePath('smb://server/share/Folder%20Name')).toBe('\\\\server\\share\\Folder Name');
  });

  it('decodes macOS SMB and AFP path components', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });

    expect(resolveStoragePath('smb://server/My%20Share/%E4%B8%AD%E6%96%87')).toBe('/Volumes/server/My Share/中文');
    expect(resolveStoragePath('afp://server/My%20Share/%E4%B8%AD%E6%96%87')).toBe('/Volumes/My Share/中文');
  });

  it('rejects encoded filesystem separators in Windows SMB paths', () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });

    expect(() => resolveStoragePath('smb://server/share/folder%5Cother')).toThrow('路径格式');
    expect(() => resolveStoragePath('smb://server/share/folder%2Fother')).toThrow('路径格式');
  });
});
