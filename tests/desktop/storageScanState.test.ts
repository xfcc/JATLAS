import { getScannedFolders } from '../../apps/desktop/renderer/src/storageScanState';

describe('storage scan results', () => {
  it('only makes the folder snapshot available to the database, category and path that started it', () => {
    const source = { databaseUrl: 'file:/library.db', tierId: 1, path: '/volumes/collection-a' };
    const scan = { source, folders: ['Example'] };

    expect(getScannedFolders(scan, { ...source, tierId: 2 })).toBeNull();
    expect(getScannedFolders(scan, { ...source, path: '/volumes/renamed' })).toBeNull();
    expect(getScannedFolders(scan, { ...source, databaseUrl: 'file:/second.db' })).toBeNull();
    expect(getScannedFolders(scan, source)).toEqual(['Example']);
  });
});
