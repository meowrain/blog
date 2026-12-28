// Articles list: filters, sorting, pagination, batch mode, delete-with-undo.

import {
  api, icon, escapeHtml, navigate, toast, openModal, confirmDialog, formatCategoryDisplay,
  formatDate, formatDateTime, relativeTime, debounce, categoryList,
} from '../core.js';
import { metaDatalists } from '../fields.js';
import { resolveAssetUrl } from '../assets.js';

const PAGE_SIZE = 20;
const ICON_IMAGE = icon('image', 20).replace(/'/g, '&#39;');
const SORT_OPTIONS = [
  { value: 'published:desc', label: '发布时间（新 → 旧）' },
  { value: 'published:asc', label: '发布时间（旧 → 新）' },
  { value: 'updated:desc', label: '更新时间（新 → 旧）' },
  { value: 'title:asc', label: '标题（A → Z）' },
  { value: 'seriesOrder:asc', label: '系列章节号（小 → 大）' },
  { value: 'path:asc', label: '文件路径（A → Z）' },
];

export async function mount(root, ctx, params) {
  ctx.setBreadcrumb([{ label: '文章' }]);
  const state = {
    page: Math.max(1, Number(params.get('page')) || 1),
    filters: {
      search: params.get('search') || '',
      category: params.get('category') || '',
      tag: params.get('tag') || '',
      draft: params.get('draft') || '',
      series: params.get('series') || '',
      pinned: params.get('pinned') || '',
      lang: params.get('lang') || '',
      sort: params.get('sort') || 'published:desc',
    },
    batchMode: false,
    selected: new Set(),
    items: [],
    total: 0,
    totalPages: 1,
    meta: { categories: [], tags: [], series: [] },
  };

  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">文章</h1>
        <p class="page-sub" id="articles-summary">加载中…</p>
      </div>
      <div class="head-actions">
        <button type="button" class="btn btn-sm" data-action="toggle-batch" id="batch-mode-btn">${icon('check', 14)}<span>批量管理</span></button>
        <button type="button" class="btn btn-primary btn-sm" data-action="new-article">${icon('plus', 14)}<span>新建文章</span></button>
      </div>
    </div>

    <div class="filter-bar">
      <div class="search-box grow" style="flex:1 1 260px;">
        <span>${icon('search', 15)}</span>
        <input class="input" type="search" id="f-search" placeholder="搜索标题、描述、标签、分类…" autocomplete="off">
      </div>
      <select class="select select-sm" id="f-category" aria-label="分类"><option value="">全部分类</option></select>
      <select class="select select-sm" id="f-tag" aria-label="标签"><option value="">全部标签</option></select>
      <select class="select select-sm" id="f-series" aria-label="系列"><option value="">全部系列</option><option value="__none__">不在系列中</option></select>
      <select class="select select-sm" id="f-draft" aria-label="状态">
        <option value="">全部状态</option>
        <option value="false">已发布</option>
        <option value="true">草稿</option>
      </select>
      <select class="select select-sm" id="f-pinned" aria-label="置顶">
        <option value="">置顶：不限</option>
        <option value="true">仅置顶</option>
        <option value="false">非置顶</option>
      </select>
      <select class="select select-sm" id="f-sort" aria-label="排序"></select>
      <button type="button" class="btn btn-sm btn-ghost" data-action="clear-filters" id="clear-filters-btn" hidden>${icon('x', 13)}<span>清除筛选</span></button>
    </div>

    <div class="batch-bar" id="batch-bar" hidden>
      <span class="batch-count" id="batch-count">已选 0 篇</span>
      <label class="check"><input type="checkbox" id="batch-select-all"> 全选本页</label>
      <button type="button" class="btn btn-xs btn-ghost" data-batch="clear">取消选择</button>
      <span class="batch-spacer"></span>
      <button type="button" class="btn btn-xs btn-success-soft" data-batch="publish">设为发布</button>
      <button type="button" class="btn btn-xs btn-warning-soft" data-batch="draft">设为草稿</button>
      <button type="button" class="btn btn-xs" data-batch="pin">置顶</button>
      <button type="button" class="btn btn-xs" data-batch="unpin">取消置顶</button>
      <button type="button" class="btn btn-xs" data-batch="add-tag">加标签</button>
      <button type="button" class="btn btn-xs" data-batch="remove-tag">移除标签</button>
      <button type="button" class="btn btn-xs" data-batch="category">改分类</button>
      <button type="button" class="btn btn-xs" data-batch="series">设系列</button>
      <button type="button" class="btn btn-xs btn-danger-soft" data-batch="delete">删除</button>
    </div>

    <div class="card list-card" id="article-list"></div>
    <div class="pagination" id="pagination"></div>
  `;

  const dom = {
    summary: root.querySelector('#articles-summary'),
    list: root.querySelector('#article-list'),
    pagination: root.querySelector('#pagination'),
    search: root.querySelector('#f-search'),
    category: root.querySelector('#f-category'),
    tag: root.querySelector('#f-tag'),
    series: root.querySelector('#f-series'),
    draft: root.querySelector('#f-draft'),
    pinned: root.querySelector('#f-pinned'),
    sort: root.querySelector('#f-sort'),
    clearFilters: root.querySelector('#clear-filters-btn'),
    batchBar: root.querySelector('#batch-bar'),
    batchCount: root.querySelector('#batch-count'),
    batchSelectAll: root.querySelector('#batch-select-all'),
    batchModeBtn: root.querySelector('#batch-mode-btn'),
  };

  dom.sort.innerHTML = SORT_OPTIONS.map((o) => `<option value="${o.value}">${escapeHtml(o.label)}</option>`).join('');
  dom.search.value = state.filters.search;
  dom.sort.value = state.filters.sort;

  const syncInputs = () => {
    dom.search.value = state.filters.search;
    dom.category.value = state.filters.category;
    dom.tag.value = state.filters.tag;
    dom.series.value = state.filters.series;
    dom.draft.value = state.filters.draft;
    dom.pinned.value = state.filters.pinned;
    dom.sort.value = state.filters.sort;
    const hasFilters = Object.entries(state.filters).some(([key, value]) => key !== 'sort' && value);
    dom.clearFilters.hidden = !hasFilters;
  };

  const writeParams = () => {
    const params = {};
    if (state.page > 1) params.page = state.page;
    Object.entries(state.filters).forEach(([key, value]) => {
      if (value && !(key === 'sort' && value === 'published:desc')) params[key] = value;
    });
    history.replaceState(null, '', `#/articles${Object.keys(params).length ? `?${new URLSearchParams(params)}` : ''}`);
  };

  const renderOptions = () => {
    dom.category.innerHTML = `<option value="">全部分类</option>${state.meta.categories
      .map((c) => `<option value="${escapeHtml(c.path)}">${escapeHtml(formatCategoryDisplay(c.path))}${c.articleCount != null ? `（${c.articleCount}）` : ''}</option>`)
      .join('')}`;
    dom.tag.innerHTML = `<option value="">全部标签</option>${state.meta.tags
      .map((t) => `<option value="${escapeHtml(t.name)}">${escapeHtml(t.name)}（${t.count}）</option>`)
      .join('')}`;
    dom.series.innerHTML = `<option value="">全部系列</option><option value="__none__">不在系列中</option>${state.meta.series
      .map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`)
      .join('')}`;
    syncInputs();
  };

  const loadMeta = async () => {
    try {
      const [categories, tags, sample] = await Promise.all([
        api.get('/categories'),
        api.get('/tags'),
        api.get('/articles?limit=100&sortBy=published&order=desc'),
      ]);
      state.meta.categories = categories || [];
      state.meta.tags = tags || [];
      // Series list: gather from a broad sample (100 newest); enough for the filter bar.
      const seriesSet = new Set();
      for (const item of sample?.data || []) if (item.series) seriesSet.add(item.series);
      state.meta.series = Array.from(seriesSet).sort((a, b) => a.localeCompare(b, 'zh-CN'));
      renderOptions();
    } catch {
      /* meta is best-effort */
    }
  };

  const renderSkeleton = () => {
    dom.list.innerHTML = Array.from({ length: 6 }, () => `
      <div class="sk-row" aria-hidden="true">
        <div class="skeleton" style="width:92px;height:62px;border-radius:8px"></div>
        <div>
          <div class="skeleton sk-line" style="width:38%"></div>
          <div class="skeleton sk-line" style="width:70%"></div>
          <div class="skeleton sk-line" style="width:28%;margin:0"></div>
        </div>
      </div>`).join('');
    dom.pagination.innerHTML = '';
  };

  const load = async ({ silent = false } = {}) => {
    if (!silent) renderSkeleton();
    const params = new URLSearchParams({ page: state.page, limit: PAGE_SIZE });
    const { sort, ...filters } = state.filters;
    Object.entries(filters).forEach(([key, value]) => {
      if (value) params.set(key, value);
    });
    const [sortBy, order] = (sort || 'published:desc').split(':');
    params.set('sortBy', sortBy);
    params.set('order', order || 'desc');

    try {
      const data = await api.get(`/articles?${params}`);
      state.items = data.data || [];
      state.total = data.total ?? state.items.length;
      state.totalPages = data.totalPages ?? Math.max(1, Math.ceil(state.total / PAGE_SIZE));
      state.page = data.page ?? state.page;
      writeParams();
      renderList();
      renderSummary(data.limit || PAGE_SIZE);
      renderPagination();
      syncBatchUi();
    } catch (error) {
      dom.list.innerHTML = `<div class="error-state"><div class="empty-icon">${icon('alert', 22)}</div><div class="empty-title">加载失败</div><div>${escapeHtml(error.message)}</div><button type="button" class="btn btn-sm" data-action="retry">重试</button></div>`;
      dom.summary.textContent = '';
    }
  };

  const renderSummary = (limit) => {
    const filtered = Object.entries(state.filters).some(([key, value]) => key !== 'sort' && value);
    const head = filtered ? `筛选出 ${state.total} 篇` : `共 ${state.total} 篇`;
    dom.summary.textContent = `${head} · 第 ${state.page} / ${state.totalPages} 页 · 每页 ${limit} 篇`;
  };

  const renderList = () => {
    if (state.items.length === 0) {
      const hasFilters = Object.entries(state.filters).some(([key, value]) => key !== 'sort' && value);
      dom.list.innerHTML = `<div class="empty-state">
        <div class="empty-icon">${icon('article', 22)}</div>
        <div class="empty-title">${hasFilters ? '没有符合条件的文章' : '还没有文章'}</div>
        <div>${hasFilters ? '试试放宽筛选条件，或清除全部筛选。' : '点击「新建文章」开始写作。'}</div>
        ${hasFilters
          ? '<button type="button" class="btn btn-sm" data-action="clear-filters">清除筛选</button>'
          : '<button type="button" class="btn btn-primary btn-sm" data-action="new-article">新建文章</button>'}
      </div>`;
      return;
    }

    dom.list.innerHTML = state.items.map((item) => {
      const cover = resolveAssetUrl(item.thumb || item.image || '');
      const tags = (item.tags || []).slice(0, 5).map((tag) => `<span class="chip">${escapeHtml(tag)}</span>`).join('');
      const selected = state.selected.has(item.path);
      const published = item.published ? formatDate(item.published) : '未定日期';
      const publishedTitle = item.published ? formatDateTime(item.published) : '';
      return `<article class="article-row${selected ? ' is-selected' : ''}" data-path="${escapeHtml(item.path)}">
        <div class="row-check">
          ${state.batchMode
            ? `<input type="checkbox" data-action="select" ${selected ? 'checked' : ''} aria-label="选择文章">`
            : `<span class="badge badge-dot ${item.draft ? 'badge-warning' : 'badge-success'}" title="${item.draft ? '草稿' : '已发布'}"></span>`}
        </div>
        <div class="thumb">${cover ? `<img src="${escapeHtml(cover)}" alt="" loading="lazy">` : ''}${icon('image', 20, cover ? 'thumb-fallback' : '')}</div>
        <div class="row-main">
          <div class="row-title-line">
            <button type="button" class="row-title" data-action="edit">${escapeHtml(item.title || '无标题')}</button>
            ${item.draft ? '<span class="badge badge-warning">草稿</span>' : '<span class="badge badge-success">已发布</span>'}
            ${item.pinned ? `<span class="badge badge-primary">${icon('pin', 11)}置顶</span>` : ''}
            ${item.series ? `<span class="badge badge-info">${escapeHtml(item.series)}${item.seriesOrder != null ? ` #${item.seriesOrder}` : ''}</span>` : ''}
          </div>
          ${item.description ? `<div class="row-desc">${escapeHtml(item.description)}</div>` : ''}
          <div class="row-meta">
            <span>${icon('category', 12)} ${escapeHtml(formatCategoryDisplay(item.category) || '未分类')}</span>
            <span title="${escapeHtml(publishedTitle)}">${icon('clock', 12)} ${escapeHtml(published)}</span>
            ${item.updated ? `<span title="更新时间 ${escapeHtml(formatDateTime(item.updated))}">更新于 ${escapeHtml(relativeTime(item.updated))}</span>` : ''}
            ${item.lang ? `<span>${escapeHtml(item.lang)}</span>` : ''}
          </div>
          ${tags ? `<div class="row-tags">${tags}</div>` : ''}
        </div>
        <div class="row-actions">
          ${state.batchMode ? '' : `
            <button type="button" class="btn btn-xs btn-ghost" data-action="toggle-draft" data-draft="${item.draft ? 'true' : 'false'}" title="${item.draft ? '发布' : '转为草稿'}">${item.draft ? '发布' : '转草稿'}</button>
            <button type="button" class="btn btn-xs btn-ghost" data-action="toggle-pin" title="置顶">${icon('pin', 13)}</button>
            <button type="button" class="btn btn-xs btn-ghost" data-action="delete" title="删除">${icon('trash', 13)}</button>
            <button type="button" class="btn btn-xs btn-soft" data-action="edit">编辑</button>`}
        </div>
      </article>`;
    }).join('');
  };

  const renderPagination = () => {
    if (state.totalPages <= 1) {
      dom.pagination.innerHTML = '';
      return;
    }
    const page = state.page;
    const total = state.totalPages;
    const pages = [];
    for (let i = Math.max(1, page - 2); i <= Math.min(total, page + 2); i += 1) pages.push(i);
    dom.pagination.innerHTML = `
      <button type="button" class="page-btn" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''}>${icon('chevronLeft', 14)}</button>
      ${pages[0] > 1 ? `<button type="button" class="page-btn" data-page="1">1</button><span class="page-ellipsis">…</span>` : ''}
      ${pages.map((p) => `<button type="button" class="page-btn ${p === page ? 'active' : ''}" data-page="${p}">${p}</button>`).join('')}
      ${pages[pages.length - 1] < total ? `<span class="page-ellipsis">…</span><button type="button" class="page-btn" data-page="${total}">${total}</button>` : ''}
      <button type="button" class="page-btn" data-page="${page + 1}" ${page >= total ? 'disabled' : ''}>${icon('chevronRight', 14)}</button>`;
  };

  const syncBatchUi = () => {
    dom.batchBar.hidden = !state.batchMode;
    dom.batchModeBtn.innerHTML = `${icon('check', 14)}<span>${state.batchMode ? '退出批量' : '批量管理'}</span>`;
    dom.batchModeBtn.classList.toggle('btn-primary', state.batchMode);
    dom.batchCount.textContent = `已选 ${state.selected.size} 篇`;
    const onPage = state.items.filter((i) => state.selected.has(i.path)).length;
    dom.batchSelectAll.checked = state.items.length > 0 && onPage === state.items.length;
    dom.batchSelectAll.indeterminate = onPage > 0 && onPage < state.items.length;
    root.querySelectorAll('[data-batch]').forEach((btn) => {
      if (btn.dataset.batch === 'clear') return;
      btn.disabled = state.selected.size === 0;
    });
  };

  const setFilter = (key, value) => {
    state.filters[key] = value;
    state.page = 1;
    state.selected.clear();
    renderList();
    load();
    syncInputs();
  };

  const clearFilters = () => {
    state.filters = { search: '', category: '', tag: '', draft: '', series: '', pinned: '', lang: '', sort: 'published:desc' };
    state.page = 1;
    syncInputs();
    load();
  };

  const goPage = (page) => {
    if (page < 1 || page > state.totalPages || page === state.page) return;
    state.page = page;
    state.selected.clear();
    load();
  };

  // --- batch ---------------------------------------------------------------

  const executeBulk = async (payload, successMessage) => {
    if (state.selected.size === 0) {
      toast('请先选择文章', { type: 'warning' });
      return;
    }
    const paths = Array.from(state.selected);
    try {
      const result = await api.post('/articles/bulk', { paths, ...payload });
      state.selected.clear();
      await Promise.all([load({ silent: true }), loadMeta()]);
      const success = result?.success ?? 0;
      const failed = result?.failed ?? 0;
      const skipped = result?.skipped ?? 0;
      const parts = [`成功 ${success}`];
      if (skipped > 0) parts.push(`跳过 ${skipped}`);
      if (failed > 0) parts.push(`失败 ${failed}`);
      toast(`${successMessage}：${parts.join('，')}`, {
        type: failed > 0 ? 'error' : 'success',
        duration: failed > 0 ? 6000 : 3200,
        action: failed > 0 ? { label: '查看失败', onClick: () => showFailures(result.failures || []) } : null,
      });
    } catch (error) {
      toast(`批量操作失败：${error.message}`, { type: 'error', duration: 5000 });
    }
  };

  const showFailures = (failures) => {
    openModal({
      title: `失败详情（${failures.length}）`,
      content: failures.map((f) => `<div class="dialog-note">${escapeHtml(f.path)} — ${escapeHtml(f.reason)}</div>`).join(''),
      confirmText: '知道了',
      cancelText: '关闭',
    });
  };

  const handleBatch = async (action) => {
    switch (action) {
      case 'clear':
        state.selected.clear();
        renderList();
        syncBatchUi();
        break;
      case 'publish':
        await executeBulk({ operation: 'set_draft', draft: false }, '已设为发布');
        break;
      case 'draft':
        await executeBulk({ operation: 'set_draft', draft: true }, '已设为草稿');
        break;
      case 'pin':
        await executeBulk({ operation: 'set_pinned', pinned: true }, '已置顶');
        break;
      case 'unpin':
        await executeBulk({ operation: 'set_pinned', pinned: false }, '已取消置顶');
        break;
      case 'add-tag':
      case 'remove-tag': {
        const { ok, value } = await openModal({
          title: action === 'add-tag' ? '追加标签' : '移除标签',
          content: `<div class="field"><label class="field-label">标签名</label><input class="input" id="bulk-tag" list="shared-tag-list" placeholder="${action === 'add-tag' ? '输入或选择标签' : '选择要移除的标签'}"></div>`,
          confirmText: '确定',
          onConfirm(body) {
            const input = body.querySelector('#bulk-tag');
            const next = input.value.trim();
            if (!next) {
              input.focus();
              return { ok: false };
            }
            return { ok: true, value: next };
          },
        }).then((r) => ({ ok: r.ok, value: r.value }));
        if (ok && value) {
          await executeBulk({ operation: action === 'add-tag' ? 'add_tag' : 'remove_tag', tag: value }, action === 'add-tag' ? '批量加标签' : '批量移除标签');
        }
        break;
      }
      case 'category': {
        const result = await openModal({
          title: '更改分类',
          content: `<div class="field"><label class="field-label">目标分类</label><input class="input" id="bulk-category" list="shared-category-list" placeholder="例如：Java > JUC"><span class="field-hint">多级分类用 &gt; 或 / 分隔；文章文件会移动到对应目录。</span></div>`,
          confirmText: '移动',
          onConfirm(body) {
            const input = body.querySelector('#bulk-category');
            const next = input.value.trim();
            if (!next) {
              input.focus();
              return { ok: false };
            }
            return { ok: true, value: next };
          },
        });
        if (result.ok && result.value) await executeBulk({ operation: 'update_category', category: result.value }, '批量改分类');
        break;
      }
      case 'series': {
        const result = await openModal({
          title: '设置系列',
          content: `<div class="field"><label class="field-label">系列名</label><input class="input" id="bulk-series" placeholder="留空表示移出系列" value="${escapeHtml(state.filters.series && state.filters.series !== '__none__' ? state.filters.series : '')}"><span class="field-hint">所有选中文章将归入同一系列；留空则从系列中移出。</span></div>`,
          confirmText: '设置',
          onConfirm(body) {
            return { ok: true, value: body.querySelector('#bulk-series').value.trim() };
          },
        });
        if (result.ok) await executeBulk({ operation: 'set_series', series: result.value ?? '' }, '批量设系列');
        break;
      }
      case 'delete': {
        const ok = await confirmDialog({
          title: '批量删除',
          message: `确认删除选中的 ${state.selected.size} 篇文章？删除后可在「备份」中恢复。`,
          confirmText: '删除',
          danger: true,
        });
        if (ok) await executeBulk({ operation: 'delete' }, '批量删除');
        break;
      }
      default:
        break;
    }
  };

  // --- single actions ------------------------------------------------------

  const toggleDraft = async (path, currentDraft) => {
    try {
      await api.patch(`/articles/${encodeURIComponent(path)}`, { draft: !currentDraft });
      await load({ silent: true });
      toast(!currentDraft ? '已转为草稿' : '已发布', { type: 'success' });
    } catch (error) {
      toast(`状态切换失败：${error.message}`, { type: 'error', duration: 4500 });
    }
  };

  const togglePin = async (path, currentPinned) => {
    try {
      await api.patch(`/articles/${encodeURIComponent(path)}`, { pinned: !currentPinned });
      await load({ silent: true });
      toast(!currentPinned ? '已置顶' : '已取消置顶', { type: 'success' });
      void 0;
    } catch (error) {
      toast(`置顶切换失败：${error.message}`, { type: 'error', duration: 4500 });
    }
  };

  const deleteWithUndo = async (path, title) => {
    const ok = await confirmDialog({
      title: '删除文章',
      message: `确认删除「${title || path}」？`,
      note: path,
      confirmText: '删除',
      danger: true,
    });
    if (!ok) return;
    try {
      const result = await api.delete(`/articles/${encodeURIComponent(path)}`);
      await Promise.all([load({ silent: true }), loadMeta()]);
      toast('文章已删除', {
        type: 'success',
        action: result?.backupPath
          ? {
              label: '撤销',
              onClick: async () => {
                try {
                  await api.post('/backups/restore', { backupPath: result.backupPath });
                  await Promise.all([load({ silent: true }), loadMeta()]);
                  toast('已撤销删除', { type: 'success' });
                } catch (error) {
                  toast(`撤销失败：${error.message}`, { type: 'error', duration: 5000 });
                }
              },
            }
          : null,
      });
    } catch (error) {
      toast(`删除失败：${error.message}`, { type: 'error', duration: 4500 });
    }
  };

  // --- events ---------------------------------------------------------------

  dom.search.addEventListener('input', debounce(() => setFilter('search', dom.search.value.trim()), 320));
  dom.category.addEventListener('change', () => setFilter('category', dom.category.value));
  dom.tag.addEventListener('change', () => setFilter('tag', dom.tag.value));
  dom.series.addEventListener('change', () => setFilter('series', dom.series.value));
  dom.draft.addEventListener('change', () => setFilter('draft', dom.draft.value));
  dom.pinned.addEventListener('change', () => setFilter('pinned', dom.pinned.value));
  dom.sort.addEventListener('change', () => setFilter('sort', dom.sort.value));

  root.addEventListener('click', (event) => {
    const pageBtn = event.target.closest('[data-page]');
    if (pageBtn) {
      goPage(Number(pageBtn.dataset.page));
      return;
    }
    const batchBtn = event.target.closest('[data-batch]');
    if (batchBtn) {
      handleBatch(batchBtn.dataset.batch);
      return;
    }
    const actionEl = event.target.closest('[data-action]');
    if (actionEl) {
      const action = actionEl.dataset.action;
      const row = actionEl.closest('.article-row');
      switch (action) {
        case 'toggle-batch':
          state.batchMode = !state.batchMode;
          if (!state.batchMode) state.selected.clear();
          renderList();
          syncBatchUi();
          return;
        case 'new-article':
          navigate('editor', { new: '1' });
          return;
        case 'clear-filters':
          clearFilters();
          return;
        case 'retry':
          load();
          return;
        case 'select':
          if (row) {
            if (actionEl.checked) state.selected.add(row.dataset.path);
            else state.selected.delete(row.dataset.path);
            row.classList.toggle('is-selected', actionEl.checked);
            syncBatchUi();
          }
          return;
        case 'edit':
          navigate('editor', { path: row?.dataset.path || '' });
          return;
        case 'toggle-draft':
          toggleDraft(row.dataset.path, actionEl.dataset.draft === 'true');
          return;
        case 'toggle-pin': {
          const item = state.items.find((i) => i.path === row.dataset.path);
          togglePin(row.dataset.path, item?.pinned);
          return;
        }
        case 'delete':
          deleteWithUndo(row.dataset.path, row.querySelector('.row-title')?.textContent);
          return;
        default:
          break;
      }
    }
    const row = event.target.closest('.article-row');
    if (row && !state.batchMode && !event.target.closest('input')) {
      navigate('editor', { path: row.dataset.path });
    }
  });

  dom.batchSelectAll.addEventListener('change', () => {
    const checked = dom.batchSelectAll.checked;
    for (const item of state.items) {
      if (checked) state.selected.add(item.path);
      else state.selected.delete(item.path);
    }
    renderList();
    syncBatchUi();
  });

  root.addEventListener('change', (event) => {
    const select = event.target.closest('[data-action="select"]');
    if (select) {
      const row = select.closest('.article-row');
      if (row) {
        if (select.checked) state.selected.add(row.dataset.path);
        else state.selected.delete(row.dataset.path);
        row.classList.toggle('is-selected', select.checked);
        syncBatchUi();
      }
    }
  });

  metaDatalists(state.meta);
  syncInputs();
  await Promise.all([loadMeta(), load()]);
  metaDatalists(state.meta);

  return {};
}

export { categoryList };
