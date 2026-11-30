import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { copyAvatarToUserData, downloadAvatarToUserData } from '../../apps/desktop/core/avatarService';

describe('avatar service', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jatlas-avatar-service-'));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  it('copies a selected local image into the app avatar directory', async () => {
    const sourcePath = path.join(tempDir, 'source.jpg');
    await fs.writeFile(sourcePath, Buffer.from('image-bytes'));

    const avatarPath = await copyAvatarToUserData(tempDir, sourcePath, 'Mikami Yua');

    expect(avatarPath).toMatch(/avatars[/\\]mikami-yua-[a-f0-9-]{36}\.jpg$/);
    await expect(fs.readFile(avatarPath, 'utf8')).resolves.toBe('image-bytes');
  });

  it('keeps copies separate when two selections happen at the same time', async () => {
    const first = path.join(tempDir, 'first.jpg');
    const second = path.join(tempDir, 'second.jpg');
    await Promise.all([fs.writeFile(first, 'first'), fs.writeFile(second, 'second')]);
    jest.spyOn(Date, 'now').mockReturnValue(1000);

    const [firstAvatar, secondAvatar] = await Promise.all([
      copyAvatarToUserData(tempDir, first, 'Example'),
      copyAvatarToUserData(tempDir, second, 'Example'),
    ]);

    expect(firstAvatar).not.toBe(secondAvatar);
    await expect(fs.readFile(firstAvatar, 'utf8')).resolves.toBe('first');
    await expect(fs.readFile(secondAvatar, 'utf8')).resolves.toBe('second');
  });

  it('downloads a Minnano avatar image into the app avatar directory', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      headers: new Headers({ 'content-type': 'image/jpeg' }),
      arrayBuffer: async () => Buffer.from('remote-image'),
    } as unknown as Response);

    const avatarPath = await downloadAvatarToUserData(tempDir, 'https://www.minnano-av.com/img/actress/832690.jpg', '奥田咲');

    expect(fetchMock).toHaveBeenCalledWith(expect.any(String), { signal: expect.any(AbortSignal) });
    expect(avatarPath).toMatch(/avatars[/\\].+-[a-f0-9-]{36}\.jpg$/);
    await expect(fs.readFile(avatarPath, 'utf8')).resolves.toBe('remote-image');
  });
});
