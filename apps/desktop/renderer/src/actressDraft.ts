import type { DesktopActressInput } from '../../core/desktopDataService';

const draftFields = [
  'name', 'tierId', 'video_count', 'embyIds', 'roman', 'aliases',
  'birthday', 'cup', 'bust', 'waist', 'hip', 'career_from', 'career_to',
  'minnano_url', 'avatar_path', 'tags',
] as const satisfies readonly (keyof DesktopActressInput)[];

function normalizedField(value: string | number | string[] | undefined, key: typeof draftFields[number]) {
  if (key === 'embyIds' || key === 'aliases' || key === 'tags') {
    return JSON.stringify(value ?? []);
  }
  return typeof value === 'string' ? value.trim() : value ?? '';
}

export function countPendingActressFields(saved: DesktopActressInput, draft: DesktopActressInput) {
  return draftFields.filter((key) => normalizedField(saved[key], key) !== normalizedField(draft[key], key)).length;
}
