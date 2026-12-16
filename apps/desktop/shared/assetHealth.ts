import type { DesktopActress } from '../core/desktopDataService';
import { getActressAge, getActressCareerDuration } from './actressProfileMetrics';

export type AssetHealthStatus = 'healthy' | 'warning' | 'overloaded';
export type ActressSortKey = 'video_count' | 'cup' | 'age' | 'career_duration' | 'asset_expanded_at';
export type SortDirection = 'asc' | 'desc';

export function getAssetHealthStatus(videoCount: number, videoLimit: number | null): AssetHealthStatus {
  if (videoLimit === null) return 'healthy';
  if (videoLimit <= 0) return videoCount > 0 ? 'overloaded' : 'healthy';
  const usageRatio = videoCount / videoLimit;
  if (usageRatio > 1.2) return 'overloaded';
  if (usageRatio > 1) return 'warning';
  return 'healthy';
}

export function assetHealthLabel(status: AssetHealthStatus) {
  if (status === 'overloaded') return '超限';
  if (status === 'warning') return '预警';
  return '健康';
}

function sortableTime(value: string | Date) {
  const timestamp = typeof value === 'string' ? Date.parse(value) : value.getTime();
  return Number.isNaN(timestamp) ? 0 : timestamp;
}

function sortableCup(value: string) {
  const cup = value.trim().toUpperCase();
  if (!cup) return Number.POSITIVE_INFINITY;
  const match = /^[A-Z]+/.exec(cup);
  if (!match) return Number.POSITIVE_INFINITY;
  return match[0].split('').reduce((rank, char) => rank * 26 + (char.charCodeAt(0) - 64), 0);
}

const nameOrder = new Intl.Collator('zh-CN');

type SortFields = Pick<DesktopActress, 'video_count' | 'career_to'> &
  Partial<Pick<DesktopActress, 'birthday' | 'career_from' | 'cup'>> &
  ({ asset_expanded_at: string } | { asset_updated_at: Date });

export function actressSortValue(row: SortFields, key: ActressSortKey, now: Date) {
  switch (key) {
    case 'video_count': return row.video_count;
    case 'age': return getActressAge(row.birthday ?? '', row.career_to, now) ?? Infinity;
    case 'career_duration': return getActressCareerDuration(row.career_from ?? '', row.career_to, now) ?? Infinity;
    case 'cup': return sortableCup(row.cup ?? '');
    case 'asset_expanded_at': return sortableTime('asset_updated_at' in row ? row.asset_updated_at : row.asset_expanded_at);
  }
}

export function actressOrder(direction: SortDirection) {
  const multiplier = direction === 'asc' ? 1 : -1;
  type Entry = { name: string; value: number };
  return (a: Entry, b: Entry) => {
    if (a.value === b.value) return nameOrder.compare(a.name, b.name);
    if (!Number.isFinite(a.value)) return 1;
    if (!Number.isFinite(b.value)) return -1;
    return (a.value - b.value) * multiplier;
  };
}

export function sortActresses(rows: DesktopActress[], key: ActressSortKey, direction: SortDirection) {
  const now = new Date();
  return rows.map((row) => ({ row, name: row.name, value: actressSortValue(row, key, now) }))
    .sort(actressOrder(direction)).map(({ row }) => row);
}

export function tierStaleCutoff(now: Date) {
  const cutoff = new Date(now);
  // Clamp the day to the last day of the target month (e.g. Aug 31 → Feb 28).
  cutoff.setMonth(now.getMonth() - 5, 0);
  cutoff.setDate(Math.min(now.getDate(), cutoff.getDate()));
  return cutoff.getTime();
}

export function tierSummary(rows: DesktopActress[], limit: number | null, now = new Date()) {
  const cutoff = tierStaleCutoff(now);
  let videos = 0, overLimit = 0, stale = 0;
  for (const row of rows) {
    videos += row.video_count;
    if (limit !== null && row.video_count > limit) overLimit++;
    if (Date.parse(row.asset_expanded_at) < cutoff) stale++;
  }
  return { videos, overLimit, stale };
}
