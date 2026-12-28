// 分类 (categories) and 标签 (tags) management views.

import {
  api, icon, escapeHtml, toast, openModal, confirmDialog, promptDialog, selectDialog, navigate,
  formatCategoryDisplay, formatBytes, relativeTime,
} from '../core.js';

export async function mountCategories(root, ctx, params) {
  ctx.setBreadcrumb([{ label: '分类' }]);
  const state = { search: params.get('search') || '', items: [] };

  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">分类</h1>
        <p class="page-sub" id="categories-summary">分类对应文章目录 · 可预先创建空分类</p>
      </div>
      <div class="head-actions">
        <button type="button" class="btn btn-primary btn-sm" data-action="new">${icon('plus', 14)}<span>新建分类</span></button>
      </div>
    </div>
    <div class="toolbar" style="margin-bottom:16px;">
      <div class="search-box grow">
        <span>${icon('search', 15)}</span>
        <input class="input" type="search" id="category-search" placeholder="搜索分类…" autocomplete="off">
      </div>
    </div>
    <div id="categories-list"></div>
  `;
  const listEl = root.querySelector('#categories-list');
  const searchEl = root.querySelector('#category-search');
  searchEl.value = state.search;

  const visible = () => {
    const keyword = state.search.trim().toLowerCase();
    if (!keyword) return state.items;
    return state.items.filter((c) => c.path.toLowerCase().includes(keyword) || c.name.toLowerCase().includes(keyword));
  };

  const render = () => {
    const items = visible();
    if (!items.length) {
      listEl.innerHTML = `<div class="card empty-state"><div class="empty-icon">${icon('category', 22)}</div><div class="empty-title">${state.search ? '没有匹配的分类' : '还没有分类'}</div><div>分类来自文章目录，也可以提前新建一个空分类。</div><button type="button" class="btn btn-primary btn-sm" data-action="new">新建分类</button></div>`;
      return;
    }
    listEl.innerHTML = `<div class="grid-cards">${items.map((category) => `
      <div class="card cat-card" data-path="${escapeHtml(category.path)}">
        <span class="person-avatar" style="border-radius:10px;">${icon('category', 18)}</span>
        <div class="cat-main">
          <div class="cat-name">
            <button type="button" class="row-title" data-action="view" style="border:0;background:transparent;padding:0;font:inherit;color:inherit;font-weight:600;">${escapeHtml(formatCategoryDisplay(category.path))}</button>
            <span class="badge">${category.articleCount} 篇</span>
          </div>
          <div class="cat-path">${escapeHtml(category.path)}</div>
        </div>
        <div class="actions">
          <button type="button" class="btn btn-xs btn-ghost btn-icon" data-action="rename" title="重命名">${icon('edit', 14)}</button>
          <button type="button" class="btn btn-xs btn-ghost btn-icon" data-action="delete" title="删除">${icon('trash', 14)}</button>
        </div>
      </div>`).join('')}</div>`;
  };

  const load = async () => {
    listEl.innerHTML = `<div class="grid-cards">${Array.from({ length: 8 }, () => `<div class="card cat-card"><span class="skeleton person-avatar" style="border-radius:10px"></span><div class="cat-main"><div class="skeleton sk-line" style="width:60%"></div><div class="skeleton sk-line" style="width:40%;margin:0"></div></div></div>`).join('')}</div>`;
    try {
      state.items = await api.get('/categories');
      root.querySelector('#categories-summary').textContent = `共 ${state.items.length} 个分类 · 分类对应文章目录，可预先创建空分类`;
      render();
    } catch (error) {
      listEl.innerHTML = `<div class="card error-state"><div class="empty-icon">${icon('alert', 22)}</div><div class="empty-title">加载失败</div><div>${escapeHtml(error.message)}</div><button type="button" class="btn btn-sm" data-action="retry">重试</button></div>`;
    }
  };

  const create = async () => {
    const value = await promptDialog({
      title: '新建分类',
      label: '分类路径',
      placeholder: '例如：Java > JUC 或 Java/JUC',
      hint: '多级分类用 > 或 / 分隔；会创建对应目录，空分类也会出现在分类页。',
      confirmText: '创建',
    });
    if (!value) return;
    try {
      await api.post('/categories', { path: value });
      toast('分类已创建', { type: 'success' });
      await load();
      ctx.refreshMeta?.();
    } catch (error) {
      toast(`创建失败：${error.message}`, { type: 'error', duration: 4500 });
    }
  };

  const rename = async (category) => {
    const value = await promptDialog({
      title: `重命名分类「${formatCategoryDisplay(category.path)}」`,
      label: '新的分类路径',
      value: category.path,
      hint: `会移动该分类下的 ${category.articleCount} 篇文章并同步 frontmatter 的 category。`,
      confirmText: '重命名',
    });
    if (!value || value === category.path) return;
    try {
      const result = await api.patch('/categories/rename', { oldName: category.path, newName: value });
      toast(`分类已重命名，处理 ${result?.count ?? 0} 篇文章`, { type: 'success' });
      await load();
      ctx.refreshMeta?.();
    } catch (error) {
      toast(`重命名失败：${error.message}`, { type: 'error', duration: 5000 });
    }
  };

  const remove = async (category) => {
    if (Number(category.articleCount) === 0) {
      const ok = await confirmDialog({
        title: `删除空分类「${formatCategoryDisplay(category.path)}」`,
        message: '该分类下没有文章，只会移除这个空目录。',
        confirmText: '删除分类',
        danger: true,
      });
      if (!ok) return;
      try {
        await api.delete(`/categories/${encodeURIComponent(category.path)}`);
        toast('空分类已删除', { type: 'success' });
        await load();
        ctx.refreshMeta?.();
      } catch (error) {
        toast(`删除分类失败：${error.message}`, { type: 'error', duration: 5000 });
      }
      return;
    }

    // Non-empty category: ask how to handle the articles.
    let others = state.items.filter((c) => c.path !== category.path);
    try {
      others = (await api.get('/categories')).filter((c) => c.path !== category.path);
    } catch {
      /* use cached */
    }
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <p style="margin:0;color:var(--text-2);">分类是文章所在的目录，请选择该分类下 ${category.articleCount} 篇文章的处理方式：</p>
      <div class="dialog-radio">
        <label><input type="radio" name="del-mode" value="move" checked> 把文章移动到其他分类</label>
        <select class="select select-sm" id="del-target">
          <option value="">（选择目标分类）</option>
          ${others.map((c) => `<option value="${escapeHtml(c.path)}">${escapeHtml(formatCategoryDisplay(c.path))}（${c.articleCount}）</option>`).join('')}
        </select>
        <label><input type="radio" name="del-mode" value="delete"> 连同文章一起删除（可在备份中恢复）</label>
      </div>
      <span class="dialog-error" id="del-error" hidden></span>
    `;
    const target = wrap.querySelector('#del-target');
    const errorEl = wrap.querySelector('#del-error');
    const result = await openModal({
      title: `删除分类「${formatCategoryDisplay(category.path)}」`,
      content: wrap,
      confirmText: '继续',
      danger: true,
      onConfirm() {
        const mode = wrap.querySelector('input[name="del-mode"]:checked').value;
        if (mode === 'move' && !target.value) {
          errorEl.textContent = '请选择目标分类';
          errorEl.hidden = false;
          target.focus();
          return { ok: false };
        }
        return { ok: true, mode, moveTo: target.value };
      },
    });
    if (!result.ok) return;
    const query = result.mode === 'move' ? `?moveTo=${encodeURIComponent(result.moveTo)}` : '?deleteArticles=true';
    try {
      const res = await api.delete(`/categories/${encodeURIComponent(category.path)}${query}`);
      toast(`分类已删除，处理 ${res?.count ?? 0} 篇文章`, { type: 'success' });
      await load();
      ctx.refreshMeta?.();
    } catch (error) {
      toast(`删除分类失败：${error.message}`, { type: 'error', duration: 5000 });
    }
  };

  root.addEventListener('click', async (event) => {
    const actionEl = event.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;
    if (action === 'new') return create();
    if (action === 'retry') return load();
    const card = event.target.closest('.cat-card');
    const category = state.items.find((c) => c.path === card?.dataset.path);
    if (!category) return;
    if (action === 'view') navigate('articles', { category: category.path });
    if (action === 'rename') rename(category);
    if (action === 'delete') remove(category);
  });

  searchEl.addEventListener('input', () => {
    state.search = searchEl.value;
    render();
  });

  await load();
  return {};
}

export async function mountTags(root, ctx, params) {
  ctx.setBreadcrumb([{ label: '标签' }]);
  const state = { search: params.get('search') || '', sort: params.get('sort') || 'count', items: [] };

  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">标签</h1>
        <p class="page-sub" id="tags-summary">标签来自文章 frontmatter，大小写不敏感；可预创建未使用的标签</p>
      </div>
      <div class="head-actions">
        <button type="button" class="btn btn-primary btn-sm" data-action="new">${icon('plus', 14)}<span>新建标签</span></button>
      </div>
    </div>
    <div class="toolbar" style="margin-bottom:16px;">
      <div class="search-box grow">
        <span>${icon('search', 15)}</span>
        <input class="input" type="search" id="tag-search" placeholder="搜索标签…" autocomplete="off">
      </div>
      <select class="select select-sm" id="tag-sort">
        <option value="count">按使用次数</option>
        <option value="name">按名称</option>
      </select>
    </div>
    <div id="tags-list"></div>
  `;
  const listEl = root.querySelector('#tags-list');
  const searchEl = root.querySelector('#tag-search');
  const sortEl = root.querySelector('#tag-sort');
  searchEl.value = state.search;
  sortEl.value = state.sort;

  const render = () => {
    const keyword = state.search.trim().toLowerCase();
    let items = state.items.filter((t) => !keyword || t.name.toLowerCase().includes(keyword));
    items = [...items].sort(state.sort === 'name'
      ? (a, b) => a.name.localeCompare(b.name, 'zh-CN')
      : (a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'));
    if (!items.length) {
      listEl.innerHTML = `<div class="card empty-state"><div class="empty-icon">${icon('tag', 22)}</div><div class="empty-title">${state.search ? '没有匹配的标签' : '还没有标签'}</div><div>标签在编辑文章时填写，会自动出现在这里。</div><button type="button" class="btn btn-primary btn-sm" data-action="new">新建标签</button></div>`;
      return;
    }
    listEl.innerHTML = `<div class="grid-cards">${items.map((tag) => `
      <div class="card tag-card" data-name="${escapeHtml(tag.name)}">
        <span class="person-avatar" style="border-radius:10px;">${icon('tag', 18)}</span>
        <div class="tag-main">
          <div class="tag-name">${escapeHtml(tag.name)}</div>
          <div class="cat-path">${tag.count} 篇文章${tag.count === 0 ? ' · 未使用' : ''}</div>
        </div>
        <div class="actions">
          <button type="button" class="btn btn-xs btn-ghost btn-icon" data-action="view" title="查看文章">${icon('article', 14)}</button>
          <button type="button" class="btn btn-xs btn-ghost btn-icon" data-action="rename" title="重命名 / 合并">${icon('edit', 14)}</button>
          <button type="button" class="btn btn-xs btn-ghost btn-icon" data-action="delete" title="从全部文章移除">${icon('trash', 14)}</button>
        </div>
      </div>`).join('')}</div>`;
  };

  const load = async () => {
    listEl.innerHTML = `<div class="grid-cards">${Array.from({ length: 10 }, () => `<div class="card tag-card"><span class="skeleton person-avatar" style="border-radius:10px"></span><div class="tag-main"><div class="skeleton sk-line" style="width:50%"></div><div class="skeleton sk-line" style="width:30%;margin:0"></div></div></div>`).join('')}</div>`;
    try {
      state.items = await api.get('/tags');
      root.querySelector('#tags-summary').textContent = `共 ${state.items.length} 个标签 · 标签来自文章 frontmatter，大小写不敏感；可预创建未使用的标签`;
      render();
    } catch (error) {
      listEl.innerHTML = `<div class="card error-state"><div class="empty-icon">${icon('alert', 22)}</div><div class="empty-title">加载失败</div><div>${escapeHtml(error.message)}</div><button type="button" class="btn btn-sm" data-action="retry">重试</button></div>`;
    }
  };

  const create = async () => {
    const name = await promptDialog({
      title: '新建标签',
      label: '标签名',
      placeholder: '例如：Java',
      hint: '标签名最多 128 个字符，不能包含逗号、方括号或换行。',
      confirmText: '创建',
    });
    if (!name) return;
    try {
      await api.post('/tags', { name });
      toast('标签已创建', { type: 'success' });
      await load();
      ctx.refreshMeta?.();
    } catch (error) {
      toast(`创建失败：${error.message}`, { type: 'error', duration: 4500 });
    }
  };

  const rename = async (tag) => {
    const name = await promptDialog({
      title: `重命名标签「${tag.name}」`,
      label: '新标签名',
      value: tag.name,
      hint: `将改写 ${tag.count} 篇文章的 frontmatter。大小写不同的同名标签会合并为一个。`,
      confirmText: '重命名',
    });
    if (!name || name === tag.name) return;
    try {
      const result = await api.patch(`/tags/${encodeURIComponent(tag.name)}`, { newName: name });
      toast(`标签已重命名，处理 ${result?.count ?? 0} 篇文章`, { type: 'success' });
      await load();
      ctx.refreshMeta?.();
    } catch (error) {
      toast(`重命名失败：${error.message}`, { type: 'error', duration: 5000 });
    }
  };

  const remove = async (tag) => {
    const ok = await confirmDialog({
      title: `删除标签「${tag.name}」`,
      message: tag.count > 0
        ? `会从 ${tag.count} 篇文章中移除该标签（文章本身不会被删除）。`
        : '该标签未被任何文章使用，将直接从列表中移除。',
      confirmText: '删除标签',
      danger: true,
    });
    if (!ok) return;
    try {
      const result = await api.delete(`/tags/${encodeURIComponent(tag.name)}`);
      toast(`标签已删除，处理 ${result?.count ?? 0} 篇文章`, { type: 'success' });
      await load();
      ctx.refreshMeta?.();
    } catch (error) {
      toast(`删除失败：${error.message}`, { type: 'error', duration: 5000 });
    }
  };

  root.addEventListener('click', async (event) => {
    const actionEl = event.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;
    if (action === 'new') return create();
    if (action === 'retry') return load();
    const card = event.target.closest('.tag-card');
    const tag = state.items.find((t) => t.name === card?.dataset.name);
    if (!tag) return;
    if (action === 'view') navigate('articles', { tag: tag.name });
    if (action === 'rename') rename(tag);
    if (action === 'delete') remove(tag);
  });

  searchEl.addEventListener('input', () => {
    state.search = searchEl.value;
    render();
  });
  sortEl.addEventListener('change', () => {
    state.sort = sortEl.value;
    render();
  });

  await load();
  return { formatBytes, relativeTime, selectDialog };
}
