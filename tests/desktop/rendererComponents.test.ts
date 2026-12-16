import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AssetsOverview } from '../../apps/desktop/renderer/src/components/AssetsOverview';
import { ActivityLogPane } from '../../apps/desktop/renderer/src/components/ActivityLogPane';
import { ActressEditorToolbar } from '../../apps/desktop/renderer/src/components/ActressEditorToolbar';
import { ActressNameCell } from '../../apps/desktop/renderer/src/components/ActressNameCell';
import { IntroPage } from '../../apps/desktop/renderer/src/components/IntroPage';
import { SettingsPage } from '../../apps/desktop/renderer/src/components/SettingsPage';

describe('renderer components', () => {
  it('renders the product boundary and natural Chinese navigation content', () => {
    const html = renderToStaticMarkup(React.createElement(IntroPage));
    expect(html).toContain('不提供账号体系');
    expect(html).toContain('把影片资产重新纳入');
  });

  it('separates actress list actions from read-only asset totals and category capacity', () => {
    const html = renderToStaticMarkup(React.createElement(AssetsOverview, {
      stats: {
        m1: { totalCount: 2, activeCount: 2, retiredCount: 0, totalAssets: 130, overloadedAssets: 30 },
        m2: { pendingEmbyLink: 1, pendingManagement: 1, pendingUpdate: 0 },
        m3: [],
      },
      chart: [],
      categories: [{ id: 1, name: '核心收藏', actressCount: 2, totalVideoCount: 130, overloadedVideoCount: 30, healthyCapacity: 100, usageText: '130.0%' }],
      onOpenCategory: () => undefined,
      onOpenMetric: () => undefined,
    }));

    expect(html).toContain('单人超限影片');
    expect(html).toContain('容量超出');
    expect(html).toContain('130.0%');
    const summary = html.match(/<dl class="asset-summary-grid">([\s\S]*?)<\/dl>/)?.[1] ?? '';
    expect(summary).toContain('影片总数');
    expect(summary).toContain('单人超限影片');
    expect(summary).toContain('待绑定 Emby');
    expect(summary).not.toContain('<button');
    const metricButtons = Array.from(html.matchAll(/<button type="button" class="asset-metric-card asset-metric-link">(.*?)<\/button>/g), ([, content]) => content);
    expect(metricButtons).toHaveLength(5);
    for (const label of ['全部演员', '现役演员', '引退演员', '单人超限演员', '30 天未扩增']) {
      expect(metricButtons.some((content) => content.includes(label) && content.includes('查看列表'))).toBe(true);
    }
  });

  it('gives repeated category actions distinct accessible names', () => {
    const html = renderToStaticMarkup(React.createElement(SettingsPage, {
      databasePath: '/tmp/jatlas.db', themeMode: 'dark', embyServerUrl: '', embyApiKey: '', saving: false,
      submitting: false, tiers: [
        { id: 1, name: '核心收藏', video_limit: 80, total_video_limit: 0, status: 'active', actressCount: 2 },
        { id: 2, name: '待整理', video_limit: 20, total_video_limit: null, status: 'active', actressCount: 3 },
      ],
      tierStoragePaths: {}, onSelectDatabase: () => undefined, onThemeChange: () => undefined,
      onEmbyServerUrlChange: () => undefined, onEmbyApiKeyChange: () => undefined, onSave: () => undefined,
      onCreateTier: () => undefined, onEditTier: () => undefined, onDeleteTier: () => undefined,
    }));

    expect(html).toContain('aria-label="编辑分类 核心收藏"');
    expect(html).toContain('aria-label="删除分类 核心收藏"');
    expect(html).toContain('<td>核心收藏</td><td>80</td><td>0</td>');
    expect(html).toContain('<td>待整理</td><td>20</td><td>自动</td>');
  });

  it('keeps task controls inside the right activity log pane', () => {
    const html = renderToStaticMarkup(React.createElement(ActivityLogPane, {
      open: true,
      running: true,
      failed: true,
      hasActivities: false,
      lines: [],
      bodyRef: { current: null },
      lastLineRef: { current: null },
      onCancel: () => undefined,
      retryFailureCount: 2,
      onRetry: () => undefined,
      onClose: () => undefined,
    }));

    expect(html).toContain('aria-label="操作日志"');
    expect(html).toContain('取消任务');
    expect(html).toContain('重试失败项 (2)');
  });

  it('mounts the latest 500 log lines and offers earlier entries without losing the final summary', () => {
    const html = renderToStaticMarkup(React.createElement(ActivityLogPane, {
      open: true, running: false, failed: false, hasActivities: true,
      lines: Array.from({ length: 503 }, (_, i) => ({ id: String(i), kind: 'event' as const, text: `line-${i}!` })),
      bodyRef: { current: null }, lastLineRef: { current: null }, onClose: () => undefined,
    }));
    expect(html).toContain('查看更早的日志');
    expect(html).not.toContain('line-2!');
    expect(html).toContain('line-3!');
    expect(html).toContain('line-502!');
  });

  it('marks retired actresses beside the name without adding status to active names', () => {
    const retiredHtml = renderToStaticMarkup(React.createElement(ActressNameCell, {
      name: '松田海',
      retired: true,
      missingEmbyId: false,
    }));
    const activeHtml = renderToStaticMarkup(React.createElement(ActressNameCell, {
      name: '青山夏子',
      retired: false,
      missingEmbyId: false,
    }));

    expect(retiredHtml).toContain('松田海<span class="actress-retired-marker" role="img" aria-label="引退" title="引退"></span>');
    expect(retiredHtml).not.toContain('已引退');
    expect(activeHtml).not.toContain('actress-retired-marker');
  });

  it('reserves an avatar slot with a decorative fallback for actors with or without an image', () => {
    const actor = { name: '松田海', retired: false, missingEmbyId: false };
    const withImage = renderToStaticMarkup(React.createElement(ActressNameCell, {
      ...actor,
      avatarSrc: 'file:///tmp/portrait.jpg',
    }));
    const withoutImage = renderToStaticMarkup(React.createElement(ActressNameCell, actor));

    for (const html of [withImage, withoutImage]) {
      expect(html).toContain('class="actress-avatar" aria-hidden="true">松');
      expect(html).toContain('class="actress-name-text">松田海');
    }
    expect(withImage).toContain('src="file:///tmp/portrait.jpg" alt="" loading="lazy"');
    expect(withoutImage).not.toContain('<img');
  });

  it('shows pending actor changes in the operation log pane', () => {
    const html = renderToStaticMarkup(React.createElement(ActivityLogPane, {
      pendingActressFields: 2,
      open: true,
      running: false,
      failed: false,
      hasActivities: false,
      lines: [],
      bodyRef: { current: null },
      lastLineRef: { current: null },
      onClose: () => undefined,
    }));

    expect(html).toContain('有 2 项更改待保存');
  });

  it('keeps operation feedback out of the actor toolbar while retaining button busy state', () => {
    const html = renderToStaticMarkup(React.createElement(ActressEditorToolbar, {
      pendingFields: 2,
      loadingProfile: true,
      saving: false,
      hasName: true,
      onBack: () => undefined,
      onFetch: () => undefined,
      onSave: () => undefined,
    }));

    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain('role="status"');
  });
});
