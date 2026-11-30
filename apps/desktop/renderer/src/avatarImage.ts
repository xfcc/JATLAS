export function localImageSrc(filePath: string) {
  const trimmed = filePath.trim();
  if (!trimmed) return '';
  const normalized = trimmed.replace(/\\/g, '/');
  const fileUrl = normalized.startsWith('/') ? `file://${normalized}` : `file:///${normalized}`;
  return encodeURI(fileUrl).replace(/[?#]/g, (character) => encodeURIComponent(character));
}
