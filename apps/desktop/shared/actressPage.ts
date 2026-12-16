import type { DesktopActress } from '../core/desktopDataService';
import type { ActressSortKey, SortDirection } from './assetHealth';
import type { AssetActressMetric } from './assetActressMetrics';

export const actressPageSize = 100;

export type ActressPageRequest = {
  source: number | AssetActressMetric;
  query: string;
  sortKey: ActressSortKey;
  direction: SortDirection;
  page: number;
  snapshot?: number;
};

export type ActressPage = {
  rows: DesktopActress[];
  total: number;
  matched: number;
  snapshot: number;
  summary: { videos: number; overLimit: number; stale: number };
};

export function pageOffset(page: number, count: number) {
  const last = Math.max(1, Math.ceil(count / actressPageSize));
  return (Math.min(last, Math.max(1, Math.trunc(page) || 1)) - 1) * actressPageSize;
}
