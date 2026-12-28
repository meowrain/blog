// Dashboard overview: counts, series distribution, recent content, health.

import { api, icon, escapeHtml, formatDate, relativeTime, navigate, formatCategoryDisplay, imgBedState, refreshImgBedStatus, renderImgBedCard } from '../core.js';

function statCard({ iconName, label, value, note = '', tone = '' }) {
  return `<div class="card stat-card">
    <div class="stat-icon" style="${tone}">${icon(iconName, 18)}</div>
    <div class="stat-label">${escapeHtml(label)}</div>
    <div class="stat-value">${escapeHtml(String(value))}</div>
    ${note ? `<div class="stat-note">${escapeHtml(note)}</div>` : ''}
  </div>`;
}

export async function mount(root, ctx) {
  ctx.setBreadcrumb([{ label: '总览' }]);
  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">总览</h1>
        <p class="page-sub">内容站点健康状态与最近动态</p>
      </div>
      <div class="head-actions">
        <button type="button" class="btn btn-sm" data-action="refresh">${icon('refresh', 14)}<span>刷新</span></button>
        <button type="button" class="btn btn-primary btn-sm" data-action="new-article">${icon('plus', 14)}<span>写文章</span></button>
      </div>
    </div>
    <div class="stat-grid" id="dash-stats">
      ${Array.from({ length: 6 }, () => `<div class="card stat-card"><div class="skeleton sk-line" style="width:50%"></div><div class="skeleton" style="height:26px;width:70%"></div><div class="skeleton sk-line" style="width:40%;margin:0"></div></div>`).join('')}
    </div>
    <div class="dash-grid section-gap">
      <div class="card card-pad" id="dash-recent">
        <div class="skeleton sk-line" style="width:30%"></div>
        <div class="skeleton sk-line" style="width:90%"></div>
        <div class="skeleton sk-line" style="width:80%"></div>
      </div>
      <div style="display:flex;flex-direction:column;gap:16px;">
        <div class="card card-pad" id="dash-series"><div class="skeleton sk-line" style="width:40%"></div></div>
        <div class="card card-pad" id="dash-backups"><div class="skeleton sk-line" style="width:40%"></div></div>
      </div>
    </div>
    <div class="card card-pad section-gap" id="dash-imgbed" data-imgbed-status>
      <div class="skeleton sk-line" style="width:24%"></div>
    </div>
    <div class="card card-pad section-gap" id="dash-health">
      <div class="skeleton sk-line" style="width:24%"></div>
    </div>
  `;

  const load = async () => {
    try {
      const data = await api.get('/dashboard');
      render(root, data, ctx);
      document.getElementById('nav-article-count').textContent = String(data.articles.total);
      document.getElementById('nav-article-count').hidden = false;
    } catch (error) {
      root.querySelector('#dash-stats').innerHTML = `<div class="card empty-state" style="grid-column:1/-1"><div class="empty-icon">${icon('alert', 22)}</div><div class="empty-title">加载失败</div><div>${escapeHtml(error.message)}</div><button type="button" class="btn btn-sm" data-action="retry">重试</button></div>`;
      root.querySelector('#dash-recent').innerHTML = '';
      root.querySelector('#dash-series').innerHTML = '';
      root.querySelector('#dash-backups').innerHTML = '';
      root.querySelector('#dash-imgbed').innerHTML = '';
      root.querySelector('#dash-health').innerHTML = '';
    }
  };

  root.addEventListener('click', (event) => {
    const target = event.target.closest('[data-action]');
    if (!target) return;
    const action = target.dataset.action;
    if (action === 'refresh' || action === 'retry') {
      load();
      refreshImgBedStatus();
    }
    if (action === 'new-article') navigate('editor', { new: '1' });
    if (action === 'open-article') navigate('editor', { path: target.dataset.path });
    if (action === 'go' && target.dataset.view) navigate(target.dataset.view);
  });

  await load();
  // 图床服务状态与内容统计并行刷新，渲染到独立卡片
  refreshImgBedStatus().then(() => renderImgBedCard(root.querySelector('[data-imgbed-status]')));
  renderImgBedCard(root.querySelector('[data-imgbed-status]'));
  return {};
}

function render(root, data, ctx) {
  const a = data.articles;
  root.querySelector('#dash-stats').innerHTML = [
    statCard({ iconName: 'article', label: '文章总数', value: a.total, note: `已发布 ${a.published} · 草稿 ${a.drafts}` }),
    statCard({ iconName: 'note', label: '碎碎念', value: data.notes.total, note: `草稿 ${data.notes.drafts} · 置顶 ${data.notes.pinned}` }),
    statCard({ iconName: 'project', label: '项目', value: data.projects.total, note: `进行中 ${data.projects.wip} · 已归档 ${data.projects.archived}` }),
    statCard({ iconName: 'friends', label: '友链', value: data.friends, note: `赞助 ${data.sponsors} 位` }),
    statCard({ iconName: 'category', label: '分类 / 标签', value: `${data.categories} / ${data.tags}`, note: `系列 ${data.series.length} 个` }),
    statCard({ iconName: 'pin', label: '置顶 / 系列', value: `${a.pinned} / ${a.inSeries}`, note: `带缩略图 ${a.withThumb} 篇` }),
  ].join('');

  // Recent content
  const recent = a.recent || [];
  root.querySelector('#dash-recent').innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">
      <div><h2 class="card-title">最近更新</h2><p class="card-desc">按发布时间 / 更新时间排序的最新文章</p></div>
      <button type="button" class="btn btn-sm btn-ghost" data-action="go" data-view="articles">查看全部</button>
    </div>
    <div class="dash-list">
      ${recent.length ? recent.map((item) => `
        <div class="dash-row">
          <div class="dash-main">
            <button type="button" class="dash-title" data-action="open-article" data-path="${escapeHtml(item.path)}" style="border:0;background:transparent;padding:0;text-align:left;color:inherit;width:100%;">${escapeHtml(item.title || item.path)}</button>
            <div class="dash-meta">
              <span>${escapeHtml(formatCategoryDisplay(item.category) || '未分类')}</span>
              ${item.series ? `<span>系列：${escapeHtml(item.series)}</span>` : ''}
              <span>${escapeHtml(formatDate(item.updated || item.published))}</span>
            </div>
          </div>
          ${item.draft ? '<span class="badge badge-warning">草稿</span>' : '<span class="badge badge-success">已发布</span>'}
        </div>`).join('') : '<div class="empty-state"><div class="empty-title">还没有文章</div></div>'}
    </div>`;

  // Series distribution
  const series = data.series || [];
  const maxCount = Math.max(1, ...series.map((s) => s.count));
  root.querySelector('#dash-series').innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;">
      <div><h2 class="card-title">系列分布</h2><p class="card-desc">共 ${series.length} 个系列，${a.inSeries} 篇文章</p></div>
    </div>
    ${series.length ? `<div class="bar-list">${series.slice(0, 8).map((s) => `
      <div class="bar-row" title="${escapeHtml(s.name)}：${s.count} 篇">
        <span class="bar-name">${escapeHtml(s.name)}</span>
        <span class="bar-track"><span class="bar-fill" style="width:${Math.max(6, Math.round((s.count / maxCount) * 100))}%"></span></span>
        <span class="bar-num">${s.count}</span>
      </div>`).join('')}</div>` : '<p class="field-hint">还没有文章设置 series 字段。</p>'}`;

  // Recent backups
  const backups = data.recentBackups || [];
  root.querySelector('#dash-backups').innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
      <div><h2 class="card-title">最近备份</h2><p class="card-desc">保留 ${data.health.backupRetentionDays} 天</p></div>
      <button type="button" class="btn btn-sm btn-ghost" data-action="go" data-view="backups">全部备份</button>
    </div>
    <div class="dash-list">
      ${backups.length ? backups.slice(0, 5).map((b) => `
        <div class="dash-row">
          <div class="dash-main">
            <div class="dash-title mono">${escapeHtml(b.sourcePath)}</div>
            <div class="dash-meta"><span>${escapeHtml(b.action)}</span><span>${escapeHtml(relativeTime(b.createdAt))}</span></div>
          </div>
        </div>`).join('') : '<p class="field-hint">还没有备份记录。</p>'}
    </div>`;

  // Health
  const h = data.health || {};
  const dirLabels = { posts: '文章目录', notes: '碎碎念目录', projects: '项目目录', about: '关于页目录', friends: '友链目录', sponsors: '赞助目录' };
  root.querySelector('#dash-health').innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;flex-wrap:wrap;gap:8px;">
      <div><h2 class="card-title">内容健康</h2><p class="card-desc">各内容目录可读性与服务配置 · 上次更新 ${escapeHtml(data.lastContentUpdate ? formatDate(data.lastContentUpdate) : '—')}</p></div>
      <button type="button" class="btn btn-sm btn-ghost" data-action="go" data-view="lint">${icon('lint', 14)}<span>内容体检</span></button>
    </div>
    <div class="health-list">
      ${Object.entries(h.contentDirs || {}).map(([key, ok]) => `
        <div class="health-item"><span class="dot ${ok ? 'ok' : 'off'}"></span><span>${escapeHtml(dirLabels[key] || key)}：${ok ? '正常' : '不可读'}</span></div>`).join('')}
      <div class="health-item"><span class="dot ${h.configFilePresent ? 'ok' : 'off'}"></span><span>站点配置文件：${h.configFilePresent ? '正常' : '缺失'}</span></div>
    </div>`;
}
