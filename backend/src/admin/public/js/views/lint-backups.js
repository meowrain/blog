// 内容体检 (content lint) and 备份 (backups) views.

import {
  api, icon, escapeHtml, toast, openModal, confirmDialog, navigate, formatBytes, formatDateTime,
  relativeTime,
} from '../core.js';

const LEVEL_META = {
  error: { label: '错误', badge: 'badge-danger', icon: 'alert' },
  warn: { label: '警告', badge: 'badge-warning', icon: 'alert' },
  info: { label: '提示', badge: 'badge-info', icon: 'info' },
};

const RULE_LABELS = {
  'category-dir-mismatch': '分类与目录不一致',
  'category-empty': '未写分类',
  'tag-case-duplicate': '标签大小写重复',
  'series-order-duplicate': '系列章节号重复',
  'series-order-gap': '系列章节号断号',
  'series-order-invalid': '系列章节号无效',
  'series-total-small': '计划章数小于已有序号',
  'description-empty': '摘要为空',
  'title-empty': '缺少标题',
  'published-invalid': '日期无效',
  'frontmatter-invalid': 'frontmatter 解析失败',
  'note-empty': '碎碎念正文为空',
  'project-url-missing': '缺少必填链接',
  'project-status-invalid': '项目状态无效',
  'json-invalid': 'JSON 解析失败',
};

const COLLECTIONS = [
  { key: '', label: '全部' },
  { key: 'posts', label: '文章' },
  { key: 'notes', label: '碎碎念' },
  { key: 'projects', label: '项目' },
  { key: 'friends', label: '友链' },
  { key: 'sponsors', label: '赞助' },
];

export async function mountLint(root, ctx, params) {
  ctx.setBreadcrumb([{ label: '内容体检' }]);
  const state = {
    collection: params.get('collection') || '',
    level: params.get('level') || '',
    report: null,
    openRules: new Set(),
  };

  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">内容体检</h1>
        <p class="page-sub" id="lint-summary">只提示、不自动修改 · 检查分类/目录、标签大小写、系列序号、空摘要等</p>
      </div>
      <div class="head-actions">
        <div class="tabs" id="lint-collections"></div>
        <button type="button" class="btn btn-sm" data-action="run">${icon('refresh', 14)}<span>重新检查</span></button>
      </div>
    </div>
    <div class="lint-summary" id="lint-summary-cards"></div>
    <div class="tabs" id="lint-levels" style="margin-bottom:14px;"></div>
    <div id="lint-groups"></div>
  `;

  const collectionsEl = root.querySelector('#lint-collections');
  const levelsEl = root.querySelector('#lint-levels');
  const groupsEl = root.querySelector('#lint-groups');
  const cardsEl = root.querySelector('#lint-summary-cards');
  const summaryEl = root.querySelector('#lint-summary');

  collectionsEl.innerHTML = COLLECTIONS.map((c) => `<button type="button" class="tab${c.key === state.collection ? ' active' : ''}" data-collection="${c.key}">${c.label}</button>`).join('');
  levelsEl.innerHTML = [['', '全部级别'], ['error', '错误'], ['warn', '警告'], ['info', '提示']]
    .map(([key, label]) => `<button type="button" class="tab${key === state.level ? ' active' : ''}" data-level="${key}">${label}</button>`).join('');

  const render = () => {
    const report = state.report;
    if (!report) return;
    cardsEl.innerHTML = `
      <div class="card lint-count"><span class="badge badge-primary" style="height:30px;padding:0 10px;">${icon('lint', 16)}</span><div><div class="count-num">${report.total}</div><div class="count-label">全部问题</div></div></div>
      <div class="card lint-count"><span class="badge badge-danger" style="height:30px;padding:0 10px;">${report.counts.error}</span><div><div class="count-num" style="color:var(--danger)">${report.counts.error}</div><div class="count-label">错误（阻塞构建）</div></div></div>
      <div class="card lint-count"><span class="badge badge-warning" style="height:30px;padding:0 10px;">${report.counts.warn}</span><div><div class="count-num" style="color:var(--warning)">${report.counts.warn}</div><div class="count-label">警告</div></div></div>
      <div class="card lint-count"><span class="badge badge-info" style="height:30px;padding:0 10px;">${report.counts.info}</span><div><div class="count-num" style="color:var(--info)">${report.counts.info}</div><div class="count-label">提示</div></div></div>`;

    const issues = report.issues.filter((issue) => {
      if (state.collection && issue.collection !== state.collection) return false;
      if (state.level && issue.level !== state.level) return false;
      return true;
    });

    if (!issues.length) {
      groupsEl.innerHTML = `<div class="card empty-state"><div class="empty-icon" style="background:var(--success-soft);color:var(--success)">${icon('check', 22)}</div><div class="empty-title">没有需要处理的问题</div><div>${report.total ? '当前筛选条件下没有匹配的问题。' : '内容状态很好，继续保持。'}</div></div>`;
      return;
    }

    const groups = new Map();
    for (const issue of issues) {
      if (!groups.has(issue.rule)) groups.set(issue.rule, []);
      groups.get(issue.rule).push(issue);
    }
    const ordered = Array.from(groups.entries()).sort((a, b) => {
      const order = { error: 0, warn: 1, info: 2 };
      return order[a[1][0].level] - order[b[1][0].level] || b[1].length - a[1].length;
    });

    groupsEl.innerHTML = ordered.map(([rule, list]) => {
      const meta = LEVEL_META[list[0].level] || LEVEL_META.info;
      const open = state.openRules.has(rule) || list.length <= 3;
      return `<div class="card lint-group" data-rule="${escapeHtml(rule)}">
        <div class="lint-rule-head" style="padding:12px 16px 8px;cursor:pointer;" data-action="toggle-rule">
          <span class="badge ${meta.badge}">${escapeHtml(meta.label)}</span>
          <strong style="flex:1;">${escapeHtml(RULE_LABELS[rule] || rule)}</strong>
          <span class="badge">${list.length} 条</span>
          <span style="color:var(--text-3);transform:rotate(${open ? '180deg' : '0'});transition:transform .15s;">${icon('chevronDown', 16)}</span>
        </div>
        ${open ? `<div class="lint-issues">${list.map((issue) => `
          <div class="lint-issue">
            <div class="lint-msg">
              <div>${escapeHtml(issue.message)}</div>
              <div class="lint-path">${escapeHtml(issue.collection)} / ${escapeHtml(issue.path)}</div>
            </div>
            ${issue.collection === 'posts'
              ? `<button type="button" class="btn btn-xs btn-soft" data-action="open-post" data-path="${escapeHtml(issue.path)}">编辑</button>`
              : issue.collection === 'notes'
                ? `<button type="button" class="btn btn-xs btn-soft" data-action="go" data-view="notes">查看</button>`
                : issue.collection === 'projects'
                  ? `<button type="button" class="btn btn-xs btn-soft" data-action="go" data-view="projects">查看</button>`
                  : `<button type="button" class="btn btn-xs btn-soft" data-action="go" data-view="${escapeHtml(issue.collection)}">查看</button>`}
          </div>`).join('')}</div>` : ''}
      </div>`;
    }).join('');
  };

  const run = async () => {
    groupsEl.innerHTML = `<div class="card card-pad">${Array.from({ length: 3 }, () => '<div class="skeleton sk-line" style="width:70%"></div><div class="skeleton sk-line" style="width:50%;margin:0"></div>').join('<div style="height:14px"></div>')}</div>`;
    try {
      state.report = await api.get(`/lint${state.collection ? `?collections=${encodeURIComponent(state.collection)}` : ''}`);
      state.openRules.clear();
      summaryEl.textContent = `上次检查 ${new Date(state.report.generatedAt).toLocaleTimeString('zh-CN')} · 只提示、不自动修改`;
      render();
      const navCount = document.getElementById('lint-count');
      if (navCount && !state.collection) {
        navCount.textContent = String(state.report.total);
        navCount.hidden = state.report.total === 0;
        navCount.classList.toggle('is-warn', state.report.counts.error + state.report.counts.warn > 0);
      }
    } catch (error) {
      groupsEl.innerHTML = `<div class="card error-state"><div class="empty-icon">${icon('alert', 22)}</div><div class="empty-title">检查失败</div><div>${escapeHtml(error.message)}</div><button type="button" class="btn btn-sm" data-action="run">重试</button></div>`;
    }
  };

  root.addEventListener('click', (event) => {
    const tab = event.target.closest('[data-collection]');
    if (tab) {
      state.collection = tab.dataset.collection;
      collectionsEl.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === tab));
      history.replaceState(null, '', state.collection ? `#/lint?collection=${encodeURIComponent(state.collection)}` : '#/lint');
      run();
      return;
    }
    const level = event.target.closest('[data-level]');
    if (level) {
      state.level = level.dataset.level;
      levelsEl.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === level));
      render();
      return;
    }
    const actionEl = event.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;
    if (action === 'run') run();
    if (action === 'toggle-rule') {
      if (event.target.closest('button[data-action]:not([data-action="toggle-rule"])')) return;
      const group = actionEl.closest('.lint-group');
      const rule = group?.dataset.rule;
      if (!rule) return;
      const body = group.querySelector('.lint-issues');
      const chevron = actionEl.querySelector('span:last-child');
      if (body) {
        body.remove();
        state.openRules.delete(rule);
        if (chevron) chevron.style.transform = 'rotate(0deg)';
        return;
      }
      state.openRules.add(rule);
      const issues = state.report.issues.filter((i) => {
        if (i.rule !== rule) return false;
        if (state.collection && i.collection !== state.collection) return false;
        if (state.level && i.level !== state.level) return false;
        return true;
      });
      group.insertAdjacentHTML('beforeend', `<div class="lint-issues">${issues.map((issue) => `
        <div class="lint-issue">
          <div class="lint-msg">
            <div>${escapeHtml(issue.message)}</div>
            <div class="lint-path">${escapeHtml(issue.collection)} / ${escapeHtml(issue.path)}</div>
          </div>
          ${issue.collection === 'posts'
            ? `<button type="button" class="btn btn-xs btn-soft" data-action="open-post" data-path="${escapeHtml(issue.path)}">编辑</button>`
            : `<button type="button" class="btn btn-xs btn-soft" data-action="go" data-view="${escapeHtml(issue.collection)}">查看</button>`}
        </div>`).join('')}</div>`);
      if (chevron) chevron.style.transform = 'rotate(180deg)';
    }
    if (action === 'open-post') navigate('editor', { path: actionEl.dataset.path });
    if (action === 'go') navigate(actionEl.dataset.view);
  });

  // Pre-fill nav badge quietly (full scan happens when user opens the view).
  await run();
  return {};
}

export async function mountBackups(root, ctx, params) {
  ctx.setBreadcrumb([{ label: '备份' }]);
  const state = {
    page: Math.max(1, Number(params.get('page')) || 1),
    totalPages: 1,
    total: 0,
    actionFilter: params.get('action') || '',
    items: [],
  };
  const PAGE_SIZE = 25;

  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">备份</h1>
        <p class="page-sub" id="backups-summary">每次写入、删除、移动都会保留上一版文件</p>
      </div>
      <div class="head-actions">
        <select class="select select-sm" id="backup-action-filter" aria-label="操作类型">
          <option value="">全部操作</option>
          <option value="write">写入 write</option>
          <option value="delete">删除 delete</option>
          <option value="move">移动 move</option>
        </select>
        <button type="button" class="btn btn-sm btn-warning-soft" data-action="prune">${icon('trash', 14)}<span>清理过期备份</span></button>
      </div>
    </div>
    <div class="card list-card">
      <div class="table-wrap" id="backup-table"></div>
    </div>
    <div class="pagination" id="backup-pagination"></div>
  `;
  const tableEl = root.querySelector('#backup-table');
  const paginationEl = root.querySelector('#backup-pagination');
  const summaryEl = root.querySelector('#backups-summary');
  const filterEl = root.querySelector('#backup-action-filter');
  filterEl.value = state.actionFilter;

  const actionBadge = (action) => ({
    write: 'badge-info',
    delete: 'badge-danger',
    move: 'badge-warning',
  }[action] || '');

  const actionLabel = (action) => ({ write: '写入', delete: '删除', move: '移动' }[action] || action);

  const render = () => {
    const items = state.actionFilter ? state.items.filter((i) => i.action === state.actionFilter) : state.items;
    if (!items.length) {
      tableEl.innerHTML = `<div class="empty-state"><div class="empty-icon">${icon('backups', 22)}</div><div class="empty-title">${state.actionFilter ? '该操作类型下没有备份' : '暂无备份'}</div><div>写入、删除或移动文章后会在这里留下记录。</div></div>`;
      return;
    }
    tableEl.innerHTML = `<table class="data-table">
      <thead><tr><th>时间</th><th>源文件</th><th>操作</th><th>大小</th><th></th></tr></thead>
      <tbody>${items.map((item) => `
        <tr data-backup="${escapeHtml(item.backupPath)}">
          <td title="${escapeHtml(formatDateTime(item.createdAt))}" style="white-space:nowrap;">${escapeHtml(relativeTime(item.createdAt))}</td>
          <td class="mono" style="word-break:break-all;">${escapeHtml(item.sourcePath)}</td>
          <td><span class="badge ${actionBadge(item.action)}">${escapeHtml(actionLabel(item.action))}</span></td>
          <td style="white-space:nowrap;">${escapeHtml(formatBytes(item.size))}</td>
          <td style="text-align:right;"><button type="button" class="btn btn-xs btn-soft" data-action="restore">恢复</button></td>
        </tr>`).join('')}</tbody>
    </table>`;
  };

  const renderPagination = () => {
    if (state.totalPages <= 1) {
      paginationEl.innerHTML = '';
      return;
    }
    const page = state.page;
    paginationEl.innerHTML = `
      <button type="button" class="page-btn" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''}>${icon('chevronLeft', 14)}</button>
      <span style="font-size:12.5px;color:var(--text-3);padding:0 8px;">第 ${page} / ${state.totalPages} 页</span>
      <button type="button" class="page-btn" data-page="${page + 1}" ${page >= state.totalPages ? 'disabled' : ''}>${icon('chevronRight', 14)}</button>`;
  };

  const load = async () => {
    tableEl.innerHTML = `<div style="padding:16px;">${Array.from({ length: 6 }, () => '<div class="skeleton sk-line" style="width:100%;height:22px;"></div>').join('')}</div>`;
    try {
      const data = await api.get(`/backups?page=${state.page}&limit=${PAGE_SIZE}`);
      state.items = data.data || [];
      state.total = data.total ?? state.items.length;
      state.totalPages = Math.max(1, Math.ceil(state.total / (data.limit || PAGE_SIZE)));
      state.page = data.page ?? state.page;
      summaryEl.textContent = `共 ${state.total} 个备份 · 第 ${state.page} / ${state.totalPages} 页 · 每页 ${data.limit || PAGE_SIZE} 个`;
      render();
      renderPagination();
    } catch (error) {
      tableEl.innerHTML = `<div class="error-state"><div class="empty-icon">${icon('alert', 22)}</div><div class="empty-title">加载失败</div><div>${escapeHtml(error.message)}</div><button type="button" class="btn btn-sm" data-action="retry">重试</button></div>`;
    }
  };

  root.addEventListener('click', async (event) => {
    const pageBtn = event.target.closest('[data-page]');
    if (pageBtn && !pageBtn.disabled) {
      state.page = Number(pageBtn.dataset.page);
      history.replaceState(null, '', `#/backups${state.page > 1 ? `?page=${state.page}` : ''}`);
      await load();
      return;
    }
    const actionEl = event.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;
    if (action === 'retry') load();
    if (action === 'prune') {
      const ok = await confirmDialog({
        title: '清理过期备份',
        message: '将删除超过保留期限的备份文件，此操作不可撤销。',
        confirmText: '开始清理',
        danger: true,
      });
      if (!ok) return;
      try {
        const result = await api.post('/backups/prune', {});
        toast(`已清理 ${result?.deleted ?? 0} 个过期备份`, { type: 'success' });
        await load();
      } catch (error) {
        toast(`清理失败：${error.message}`, { type: 'error', duration: 4500 });
      }
    }
    if (action === 'restore') {
      const backupPath = actionEl.closest('tr')?.dataset.backup;
      if (!backupPath) return;
      const ok = await confirmDialog({
        title: '恢复备份',
        message: '恢复会用所选备份内容覆盖目标文件（当前内容会先自动备份）。',
        note: backupPath,
        confirmText: '恢复',
        danger: true,
      });
      if (!ok) return;
      try {
        const result = await api.post('/backups/restore', { backupPath });
        toast(`已恢复到 ${result?.restoredPath || '目标文件'}`, { type: 'success', duration: 4000 });
        await load();
      } catch (error) {
        toast(`恢复失败：${error.message}`, { type: 'error', duration: 5000 });
      }
    }
  });

  filterEl.addEventListener('change', () => {
    state.actionFilter = filterEl.value;
    render();
  });

  await load();
  return { openModal };
}
