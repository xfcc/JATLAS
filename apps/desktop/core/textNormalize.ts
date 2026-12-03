export function normalizeComparableName(value: string): string {
  return value.trim().normalize('NFC');
}

export function normalizeStorageImportName(name: string): string {
  return normalizeComparableName(name).toLocaleLowerCase();
}
