export type StorageScanSource = {
  databaseUrl: string;
  tierId: number;
  path: string;
};

export type StorageScanSnapshot = {
  source: StorageScanSource;
  folders: string[];
};

export function getScannedFolders(scan: StorageScanSnapshot | null, source: StorageScanSource | null) {
  if (!scan || !source) return null;
  const previous = scan.source;
  return previous.databaseUrl === source.databaseUrl && previous.tierId === source.tierId && previous.path === source.path
    ? scan.folders
    : null;
}
