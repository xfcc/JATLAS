import { actressStatusFromCareerTo } from './actressProfileRules';

export type AssetActressMetric = 'all' | 'active' | 'retired' | 'over-limit' | 'stale';

type MetricActress = {
  career_to: string;
  video_count: number;
  asset_updated_at: Date | string;
  tier: { video_limit: number | null };
};

export function assetActressMetricFilters(): Record<AssetActressMetric, (row: MetricActress) => boolean> {
  const thirtyDaysAgo = new Date();
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
  const active = (row: MetricActress) => actressStatusFromCareerTo(row.career_to) === 'active';

  return {
    all: () => true,
    active,
    retired: (row) => !active(row),
    'over-limit': (row) => row.tier.video_limit !== null && row.video_count > row.tier.video_limit,
    stale: (row) => active(row) && new Date(row.asset_updated_at) < thirtyDaysAgo,
  };
}
