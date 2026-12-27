// 碎碎念 (notes): timeline cards + create/edit via modal editor.

import {
  api, icon, escapeHtml, navigate, toast, openModal, confirmDialog, formatDateTime, relativeTime,
  toDateTimeLocal, fromDateTimeLocal, uploadState,
} from '../core.js';
import { renderMarkdown } from '../markdown.js';
import { createTagInput, createImageField } from '../fields.js';

export async function mount(root, ctx, params) {
  ctx.setBreadcrumb([{ label: '碎碎念' }]);
  const state = {
    search: params.get('search') || '',
    draft: params.get('draft') || '',
    tag: params.get('tag') || '',
    items: [],
  };

  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">碎碎念</h1>
        <p class="page-sub" id="notes-summary">短笔记与随手记 · /notes/ 时间线</p>
      </div>
      <div class="head-actions">
        <button type="button" class="btn btn-primary btn-sm" data-action="new-note">${icon('plus', 14)}<span>写一条</span></button>
      </div>
    </div>
    <div class="toolbar" style="margin-bottom:16px;">
      <div class="search-box grow">
        <span>${icon('search', 15)}</span>
        <input class="input" type="search" id="note-search" placeholder="搜索碎碎念正文、标题、标签…" autocomplete="off">
      </div>
      <select class="select select-sm" id="note-draft">
        <option value="">全部状态</option>
        <option value="false">已发布</option>
        <option value="true">草稿</option>
      </select>
    </div>
    <div id="notes-list"></div>
  `;

  const listEl = root.querySelector('#notes-list');
  const searchEl = root.querySelector('#note-search');
  const draftEl = root.querySelector('#note-draft');
  searchEl.value = state.search;
  draftEl.value = state.draft;

  const renderCards = () => {
    if (!state.items.length) {
      listEl.innerHTML = `<div class="card empty-state"><div class="empty-icon">${icon('note', 22)}</div><div class="empty-title">${state.search || state.draft ? '没有符合条件的碎碎念' : '还没有碎碎念'}</div><div>${state.search || state.draft ? '试试换个关键词或清除筛选。' : '记录一条今天想到的小事。'}</div>${state.search || state.draft ? '<button type="button" class="btn btn-sm" data-action="clear">清除筛选</button>' : '<button type="button" class="btn btn-primary btn-sm" data-action="new-note">写一条</button>'}</div>`;
      return;
    }
    listEl.innerHTML = `<div class="grid-cards wide">${state.items.map((note) => `
      <article class="card note-card${note.pinned ? ' pinned' : ''}${note.draft ? ' is-draft' : ''}" data-path="${escapeHtml(note.path)}">
        <div class="note-head">
          ${note.pinned ? `<span class="badge badge-primary">${icon('pin', 11)}置顶</span>` : ''}
          ${note.draft ? '<span class="badge badge-warning">草稿</span>' : ''}
          ${note.unlockAt ? `<span class="badge badge-info" title="解锁时间 ${escapeHtml(formatDateTime(note.unlockAt))}">${icon('lock', 11)}时间胶囊</span>` : ''}
          <span title="${escapeHtml(formatDateTime(note.published))}">${escapeHtml(relativeTime(note.published))}</span>
          ${note.mood ? `<span>· ${escapeHtml(note.mood)}</span>` : ''}
          ${note.location ? `<span>· ${escapeHtml(note.location)}</span>` : ''}
        </div>
        ${note.title ? `<div class="note-title">${escapeHtml(note.title)}</div>` : ''}
        <div class="note-body">${escapeHtml(note.excerpt || '（空）')}</div>
        ${(note.tags || []).length ? `<div style="display:flex;gap:5px;flex-wrap:wrap;">${note.tags.map((t) => `<button type="button" class="chip" data-action="filter-tag" data-tag="${escapeHtml(t)}">#${escapeHtml(t)}</button>`).join('')}</div>` : ''}
        <div class="note-foot">
          <span class="mono" style="font-size:11px;color:var(--text-3);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(note.path)}</span>
          <button type="button" class="btn btn-xs btn-ghost" data-action="toggle-pin" title="${note.pinned ? '取消置顶' : '置顶'}">${icon('pin', 13)}</button>
          <button type="button" class="btn btn-xs btn-ghost" data-action="toggle-draft">${note.draft ? '发布' : '转草稿'}</button>
          <button type="button" class="btn btn-xs btn-ghost" data-action="delete" title="删除">${icon('trash', 13)}</button>
          <button type="button" class="btn btn-xs btn-soft" data-action="edit">编辑</button>
        </div>
      </article>`).join('')}</div>`;
  };

  const load = async () => {
    listEl.innerHTML = `<div class="grid-cards wide">${Array.from({ length: 4 }, () => `<div class="card note-card"><div class="skeleton sk-line" style="width:30%"></div><div class="skeleton sk-line" style="width:90%"></div><div class="skeleton sk-line" style="width:70%;margin:0"></div></div>`).join('')}</div>`;
    const query = new URLSearchParams();
    if (state.search) query.set('search', state.search);
    if (state.draft) query.set('draft', state.draft);
    if (state.tag) query.set('tag', state.tag);
    try {
      state.items = await api.get(`/notes${query.toString() ? `?${query}` : ''}`);
      root.querySelector('#notes-summary').textContent = `共 ${state.items.length} 条${state.tag ? ` · 标签 #${state.tag}` : ''}`;
      renderCards();
    } catch (error) {
      listEl.innerHTML = `<div class="card error-state"><div class="empty-icon">${icon('alert', 22)}</div><div class="empty-title">加载失败</div><div>${escapeHtml(error.message)}</div><button type="button" class="btn btn-sm" data-action="retry">重试</button></div>`;
    }
  };

  const openEditor = async (notePath = null) => {
    let note = { path: null, frontmatter: { published: new Date().toISOString(), title: '', tags: [], draft: false, pinned: false, mood: '', location: '' }, content: '' };
    if (notePath) {
      try {
        const existing = await api.get(`/notes/${encodeURIComponent(notePath)}`);
        note = {
          ...existing,
          frontmatter: { ...note.frontmatter, ...existing.frontmatter },
        };
      } catch (error) {
        toast(`加载碎碎念失败：${error.message}`, { type: 'error' });
        return;
      }
    }
    const fm = note.frontmatter;
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <div class="field">
        <label class="field-label" for="ne-content">正文（Markdown）</label>
        <textarea class="textarea textarea-mono" id="ne-content" rows="10" placeholder="写点什么…"></textarea>
      </div>
      <div class="field-row">
        <div class="field">
          <label class="field-label" for="ne-published">发布时间</label>
          <input class="input input-sm" type="datetime-local" id="ne-published">
        </div>
        <div class="field">
          <label class="field-label" for="ne-title">标题（可选）</label>
          <input class="input input-sm" type="text" id="ne-title" placeholder="留空则用正文第一句" autocomplete="off">
        </div>
      </div>
      <div class="field-grid-3">
        <div class="field">
          <label class="field-label" for="ne-mood">心情 mood</label>
          <input class="input input-sm" type="text" id="ne-mood" placeholder="可选">
        </div>
        <div class="field">
          <label class="field-label" for="ne-location">位置 location</label>
          <input class="input input-sm" type="text" id="ne-location" placeholder="可选">
        </div>
        <div class="field">
          <label class="field-label" for="ne-unlock">时间胶囊 unlockAt</label>
          <input class="input input-sm" type="datetime-local" id="ne-unlock">
        </div>
      </div>
      <div class="field">
        <label class="field-label">标签</label>
        <div id="ne-tags"></div>
      </div>
      <div class="field-row">
        <div class="field">
          <label class="field-label" for="ne-slug">文件名（不含 .md）</label>
          <input class="input input-sm" type="text" id="ne-slug" placeholder="留空自动按日期生成" autocomplete="off">
        </div>
        <div class="field" style="justify-content:flex-end;">
          <div style="display:flex;gap:14px;flex-wrap:wrap;padding-top:6px;">
            <label class="switch"><input type="checkbox" id="ne-pinned"><span class="switch-track"></span><span>置顶</span></label>
            <label class="switch"><input type="checkbox" id="ne-draft"><span class="switch-track"></span><span>草稿</span></label>
          </div>
        </div>
      </div>
      <div class="field">
        <span class="field-label">正文预览</span>
        <div class="md-body" id="ne-preview" style="max-height:160px;overflow:auto;padding:10px;border:1px solid var(--border);border-radius:12px;background:var(--bg-soft);"></div>
      </div>
    `;
    const contentEl = wrap.querySelector('#ne-content');
    const publishedEl = wrap.querySelector('#ne-published');
    const titleEl = wrap.querySelector('#ne-title');
    const moodEl = wrap.querySelector('#ne-mood');
    const locationEl = wrap.querySelector('#ne-location');
    const unlockEl = wrap.querySelector('#ne-unlock');
    const slugEl = wrap.querySelector('#ne-slug');
    const pinnedEl = wrap.querySelector('#ne-pinned');
    const draftEl = wrap.querySelector('#ne-draft');
    const previewEl = wrap.querySelector('#ne-preview');
    const tagInput = createTagInput({ placeholder: '回车添加标签', datalistId: 'shared-tag-list' });
    wrap.querySelector('#ne-tags').appendChild(tagInput.element);

    contentEl.value = note.content || '';
    publishedEl.value = toDateTimeLocal(fm.published);
    titleEl.value = fm.title || '';
    moodEl.value = fm.mood || '';
    locationEl.value = fm.location || '';
    unlockEl.value = fm.unlockAt ? toDateTimeLocal(fm.unlockAt) : '';
    slugEl.value = note.path ? note.path.replace(/\.md$/, '') : '';
    slugEl.addEventListener('blur', async () => {
      const candidate = slugEl.value.trim();
      if (!candidate) return;
      const fileName = `${candidate}.md`;
      if (fileName === note.path) return;
      try {
        const list = await api.get('/notes');
        if (list.some((item) => item.path === fileName)) {
          toast(`文件名 ${fileName} 已存在，请换一个名称`, { type: 'warning', duration: 4000 });
        }
      } catch {
        /* ignore */
      }
    });
    pinnedEl.checked = Boolean(fm.pinned);
    draftEl.checked = Boolean(fm.draft);
    tagInput.setTags(fm.tags || []);
    const renderPreview = () => {
      previewEl.innerHTML = renderMarkdown(contentEl.value);
    };
    contentEl.addEventListener('input', renderPreview);
    renderPreview();

    const result = await openModal({
      title: notePath ? `编辑碎碎念 · ${notePath}` : '写一条碎碎念',
      content: wrap,
      wide: true,
      confirmText: notePath ? '保存' : '创建',
      onConfirm(body) {
        const content = contentEl.value;
        if (!content.trim() && !titleEl.value.trim()) {
          toast('正文不能为空', { type: 'warning' });
          contentEl.focus();
          return { ok: false };
        }
        const payload = {
          content,
          title: titleEl.value.trim(),
          tags: tagInput.getTags(),
          mood: moodEl.value.trim(),
          location: locationEl.value.trim(),
          pinned: pinnedEl.checked,
          draft: draftEl.checked,
        };
        const published = fromDateTimeLocal(publishedEl.value);
        if (published) payload.published = new Date(published).toISOString().slice(0, 19);
        payload.unlockAt = unlockEl.value ? `${unlockEl.value}:00` : null;
        const slug = slugEl.value.trim();
        if (!notePath && slug) payload.slug = slug;
        if (notePath && slug && `${slug}.md` !== notePath) payload.newSlug = slug;
        body._payload = payload;
        return { ok: true, payload };
      },
    });
    if (!result.ok) return;
    try {
      if (notePath) await api.patch(`/notes/${encodeURIComponent(notePath)}`, result.payload);
      else await api.post('/notes', result.payload);
      toast(notePath ? '碎碎念已保存' : '碎碎念已发布', { type: 'success' });
      await load();
    } catch (error) {
      toast(`保存失败：${error.message}`, { type: 'error', duration: 5000 });
    }
  };

  const bindActions = () => {
    root.addEventListener('click', async (event) => {
      const actionEl = event.target.closest('[data-action]');
      if (!actionEl) return;
      const action = actionEl.dataset.action;
      if (action === 'new-note') {
        openEditor();
        return;
      }
      if (action === 'clear') {
        state.search = '';
        state.draft = '';
        state.tag = '';
        searchEl.value = '';
        draftEl.value = '';
        load();
        return;
      }
      if (action === 'retry') {
        load();
        return;
      }
      const card = event.target.closest('.note-card');
      const path = card?.dataset.path;
      if (!path) return;
      const note = state.items.find((n) => n.path === path);
      try {
        switch (action) {
          case 'filter-tag':
            state.tag = state.tag === actionEl.dataset.tag ? '' : actionEl.dataset.tag;
            await load();
            break;
          case 'edit':
            openEditor(path);
            break;
          case 'toggle-pin':
            await api.patch(`/notes/${encodeURIComponent(path)}/toggle-pinned`, { pinned: !note?.pinned });
            await load();
            toast(note?.pinned ? '已取消置顶' : '已置顶', { type: 'success' });
            break;
          case 'toggle-draft':
            await api.patch(`/notes/${encodeURIComponent(path)}/toggle-draft`, { draft: !note?.draft });
            await load();
            toast(note?.draft ? '已发布' : '已转为草稿', { type: 'success' });
            break;
          case 'delete': {
            const ok = await confirmDialog({
              title: '删除碎碎念',
              message: `确认删除「${note?.title || note?.excerpt || path}」？`,
              note: path,
              confirmText: '删除',
              danger: true,
            });
            if (!ok) break;
            const result = await api.delete(`/notes/${encodeURIComponent(path)}`);
            await load();
            toast('碎碎念已删除', {
              type: 'success',
              action: result?.backupPath
                ? {
                    label: '撤销',
                    onClick: async () => {
                      try {
                        await api.post('/backups/restore', { backupPath: result.backupPath });
                        await load();
                        toast('已撤销删除', { type: 'success' });
                      } catch (error) {
                        toast(`撤销失败：${error.message}`, { type: 'error' });
                      }
                    },
                  }
                : null,
            });
            break;
          }
          default:
            break;
        }
      } catch (error) {
        toast(`操作失败：${error.message}`, { type: 'error', duration: 4500 });
      }
    });

    let searchTimer;
    searchEl.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        state.search = searchEl.value.trim();
        load();
      }, 300);
    });
    draftEl.addEventListener('change', () => {
      state.draft = draftEl.value;
      load();
    });
  };

  bindActions();
  await load();
  return {};
}

export { uploadState, createImageField, navigate };
