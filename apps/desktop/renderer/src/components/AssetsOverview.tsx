import type { DesktopAssetLogChartRow, DesktopDashboardStats } from '../../../core/desktopDataService';
import type { AssetActressMetric } from '../../../shared/assetActressMetrics';
import { assetActressMetricLabels, assetMetricCopy } from '../metricCopy';
import { terminalProgressBar } from '../terminalDesign';
import type { AssetCategoryCard } from '../workspaceNavigation';

type AssetsOverviewProps = {
  stats: DesktopDashboardStats;
  chart: DesktopAssetLogChartRow[];
  categories: AssetCategoryCard[];
  onOpenCategory: (tierId: number) => void;
  onOpenMetric: (metric: AssetActressMetric) => void;
};

function AssetSummaryMetric({ label, value, description }: {
  label: string;
  value: number;
  description?: string;
}) {
  return (
    <div className="asset-summary-metric">
      <dt title={description}>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function ActressListMetric({ label, value, description, onOpen }: {
  label: string;
  value: number;
  description?: string;
  onOpen: () => void;
}) {
  return (
    <button type="button" className="asset-metric-card asset-metric-link" onClick={onOpen}>
      <span className="asset-metric-label" title={description}>{label}</span>
      <span className="asset-metric-value">{value}</span>
      <span className="asset-metric-action">查看列表 <span aria-hidden="true">→</span></span>
    </button>
  );
}

export function AssetsOverview({ stats, chart, categories, onOpenCategory, onOpenMetric }: AssetsOverviewProps) {
  return (
    <div className="assets-overview">
      <h2>当前资产状态</h2>
      <dl className="asset-summary-grid">
        <AssetSummaryMetric label="影片总数" value={stats.m1.totalAssets} description="按演员累计。同一部影片关联多个演员或多个 Emby ID 时可能重复计数。" />
        <AssetSummaryMetric label={assetMetricCopy.actressOverLimitVideos.label} value={stats.m1.overloadedAssets} description={assetMetricCopy.actressOverLimitVideos.description} />
        <AssetSummaryMetric label="待绑定 Emby" value={stats.m2.pendingEmbyLink} />
      </dl>
      <div className="asset-metric-grid" role="group" aria-label="演员列表">
        <ActressListMetric label={assetActressMetricLabels.all} value={stats.m1.totalCount} onOpen={() => onOpenMetric('all')} />
        <ActressListMetric label={assetActressMetricLabels.active} value={stats.m1.activeCount} onOpen={() => onOpenMetric('active')} />
        <ActressListMetric label={assetActressMetricLabels.retired} value={stats.m1.retiredCount} onOpen={() => onOpenMetric('retired')} />
        <ActressListMetric label={assetActressMetricLabels['over-limit']} value={stats.m2.pendingManagement} description={assetMetricCopy.actressesOverLimit.description} onOpen={() => onOpenMetric('over-limit')} />
        <ActressListMetric label={assetActressMetricLabels.stale} value={stats.m2.pendingUpdate} description={assetMetricCopy.activeNotUpdatedThirtyDays.description} onOpen={() => onOpenMetric('stale')} />
      </div>

      <h2>分类</h2>
      {categories.length > 0 ? (
        <div className="asset-category-grid">
          {categories.map((card) => (
            <button type="button" className="asset-category-card" key={card.id} onClick={() => onOpenCategory(card.id)}>
              <span className="asset-category-card-top"><strong>{card.name}</strong></span>
              <span className="asset-category-card-stats">
                <span><small>演员</small><b>{card.actressCount}</b></span>
                <span><small>影片</small><b>{card.totalVideoCount}</b></span>
                <span><small title={assetMetricCopy.tierCapacityOverflow.description}>{assetMetricCopy.tierCapacityOverflow.label}</small><b>{card.overloadedVideoCount}</b></span>
              </span>
              <span className="asset-category-progress">{terminalProgressBar(card.totalVideoCount, card.healthyCapacity, 18)} {card.usageText}</span>
            </button>
          ))}
        </div>
      ) : (
        <section className="empty-state"><p>还没有分类。请先到“配置”中新建分类，并设置存储目录。</p></section>
      )}

      <h3>资产日志（近 6 个月）</h3>
      <section className="asset-log-table-wrap">
        <table className="asset-log-table">
          <thead><tr><th>月份</th><th>收录扩张</th><th>资产入库</th><th>资产出库</th></tr></thead>
          <tbody>{chart.map((row) => <tr key={row.name}><td>{row.name}</td><td>{row['收录扩张']}</td><td>{row['资产入库']}</td><td>{row['资产出库']}</td></tr>)}</tbody>
        </table>
      </section>
    </div>
  );
}
