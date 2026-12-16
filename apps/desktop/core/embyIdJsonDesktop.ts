export function normalizeEmbyIdList(value: unknown): string[] {
  if (typeof value === 'string') {
    if (value === '[]') return [];
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  const ids: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.trim()) ids.push(item.trim());
  }
  return ids;
}

export function toEmbyIdJson(ids: string[] | undefined): string {
  return JSON.stringify(normalizeEmbyIdList(ids ?? []));
}
