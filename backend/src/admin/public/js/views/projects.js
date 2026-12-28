// 项目 (projects): cover cards + create/edit modal with Markdown body.

import {
  api, icon, escapeHtml, toast, openModal, confirmDialog, formatDate,
  toDateInput,
} from '../core.js';
import { renderMarkdown } from '../markdown.js';
import { createTagInput, createImageField, ensureDatalist } from '../fields.js';
import { resolveAssetUrl } from '../assets.js';

const STATUS_LABELS = { active: '活跃', wip: '开发中', archived: '已归档' };
const STATUS_BADGE = { active: 'badge-success', wip: 'badge-warning', archived: '' };

export async function mount(root, ctx, params) {
  ctx.setBreadcrumb([{ label: '项目' }]);
  const state = {
    search: params.get('search') || '',
    status: params.get('status') || '',
    draft: params.get('draft') || '',
    items: [],
  };

  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">项目</h1>
        <p class="page-sub" id="projects-summary">/projects/ 卡片与详情页</p>
      </div>
      <div class="head-actions">
        <button type="button" class="btn btn-primary btn-sm" data-action="new-project">${icon('plus', 14)}<span>新建项目</span></button>
      </div>
    </div>
    <div class="toolbar" style="margin-bottom:16px;">
      <div class="search-box grow">
        <span>${icon('search', 15)}</span>
        <input class="input" type="search" id="project-search" placeholder="搜索项目名、简介、标签…" autocomplete="off">
      </div>
      <select class="select select-sm" id="project-status">
        <option value="">全部状态</option>
        <option value="active">活跃</option>
        <option value="wip">开发中</option>
        <option value="archived">已归档</option>
      </select>
      <select class="select select-sm" id="project-draft">
        <option value="">发布状态不限</option>
        <option value="false">已发布</option>
        <option value="true">草稿</option>
      </select>
    </div>
    <div id="projects-list"></div>
  `;

  const listEl = root.querySelector('#projects-list');
  const searchEl = root.querySelector('#project-search');
  const statusEl = root.querySelector('#project-status');
  const draftEl = root.querySelector('#project-draft');
  searchEl.value = state.search;

  const renderCards = () => {
    if (!state.items.length) {
      listEl.innerHTML = `<div class="card empty-state"><div class="empty-icon">${icon('project', 22)}</div><div class="empty-title">${state.search || state.status || state.draft ? '没有符合条件的项目' : '还没有项目'}</div><div>${state.search || state.status || state.draft ? '试试放宽筛选条件。' : '把正在做或做过的东西整理成卡片。'}</div>${state.search || state.status || state.draft ? '<button type="button" class="btn btn-sm" data-action="clear">清除筛选</button>' : '<button type="button" class="btn btn-primary btn-sm" data-action="new-project">新建项目</button>'}</div>`;
      return;
    }
    listEl.innerHTML = `<div class="grid-cards">${state.items.map((item) => {
      const fm = item.frontmatter;
      return `<article class="card project-card" data-slug="${escapeHtml(item.slug)}">
        <div class="project-cover">
          ${fm.image
            ? `<img src="${escapeHtml(resolveAssetUrl(fm.image))}" alt="" loading="lazy" onerror="this.remove()">`
            : `<div class="project-cover-empty">${icon('image', 26)}</div>`}
          <div style="position:absolute;top:10px;left:10px;display:flex;gap:6px;flex-wrap:wrap;">
            ${fm.featured ? `<span class="badge badge-primary">${icon('star', 11)}精选</span>` : ''}
            ${fm.draft ? '<span class="badge badge-warning">草稿</span>' : ''}
          </div>
        </div>
        <div class="project-body">
          <div class="project-head">
            ${fm.logo ? `<img class="project-logo" src="${escapeHtml(resolveAssetUrl(fm.logo))}" alt="" loading="lazy" data-fallback-icon="project">` : `<span class="project-logo" style="display:grid;place-items:center;color:var(--text-3)">${icon('project', 18)}</span>`}
            <div style="min-width:0;flex:1;">
              <div class="project-title">${escapeHtml(fm.title || item.slug)}</div>
              <div style="font-size:12px;color:var(--text-3);display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
                <span class="badge ${STATUS_BADGE[fm.status] || ''}">${escapeHtml(STATUS_LABELS[fm.status] || fm.status)}</span>
                ${fm.order != null ? `<span>排序 #${fm.order}</span>` : ''}
                <span>${escapeHtml(formatDate(fm.published))}</span>
              </div>
            </div>
          </div>
          <div class="project-desc">${escapeHtml(fm.description || '（暂无简介）')}</div>
          ${(fm.tags || []).length ? `<div style="display:flex;gap:5px;flex-wrap:wrap;">${fm.tags.map((t) => `<span class="chip">${escapeHtml(t)}</span>`).join('')}</div>` : ''}
          <div class="project-links">
            ${fm.url ? `<a href="${escapeHtml(fm.url)}" target="_blank" rel="noopener">${icon('globe', 12)}官网</a>` : ''}
            ${fm.repo ? `<a href="${escapeHtml(fm.repo)}" target="_blank" rel="noopener">${icon('external', 12)}GitHub</a>` : ''}
            ${fm.cnb ? `<a href="${escapeHtml(fm.cnb)}" target="_blank" rel="noopener">${icon('external', 12)}CNB</a>` : ''}
          </div>
          <div class="project-foot">
            <span class="mono" style="font-size:11px;color:var(--text-3);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(item.path)}</span>
            <button type="button" class="btn btn-xs btn-ghost" data-action="toggle-featured" title="${fm.featured ? '取消精选' : '设为精选'}">${icon('star', 13)}</button>
            <button type="button" class="btn btn-xs btn-ghost" data-action="toggle-draft">${fm.draft ? '发布' : '转草稿'}</button>
            <button type="button" class="btn btn-xs btn-ghost" data-action="delete" title="删除">${icon('trash', 13)}</button>
            <button type="button" class="btn btn-xs btn-soft" data-action="edit">编辑</button>
          </div>
        </div>
      </article>`;
    }).join('')}</div>`;
  };

  const load = async () => {
    listEl.innerHTML = `<div class="grid-cards">${Array.from({ length: 3 }, () => `<div class="card project-card"><div class="project-cover"></div><div class="project-body"><div class="skeleton sk-line" style="width:40%"></div><div class="skeleton sk-line" style="width:90%"></div><div class="skeleton sk-line" style="width:60%;margin:0"></div></div></div>`).join('')}</div>`;
    const query = new URLSearchParams();
    if (state.search) query.set('search', state.search);
    if (state.status) query.set('status', state.status);
    if (state.draft) query.set('draft', state.draft);
    try {
      state.items = await api.get(`/projects${query.toString() ? `?${query}` : ''}`);
      root.querySelector('#projects-summary').textContent = `共 ${state.items.length} 个项目`;
      renderCards();
    } catch (error) {
      listEl.innerHTML = `<div class="card error-state"><div class="empty-icon">${icon('alert', 22)}</div><div class="empty-title">加载失败</div><div>${escapeHtml(error.message)}</div><button type="button" class="btn btn-sm" data-action="retry">重试</button></div>`;
    }
  };

  const openEditor = async (slug = null) => {
    let project = {
      slug: null,
      path: null,
      frontmatter: {
        title: '', description: '', url: '', repo: '', cnb: '', icon: 'material-symbols:rocket-launch-outline-rounded',
        logo: '', image: '', tags: [], status: 'active', featured: false, order: undefined, published: new Date().toISOString(), draft: false,
      },
      content: '',
    };
    if (slug) {
      try {
        const existing = await api.get(`/projects/${encodeURIComponent(slug)}.md`);
        project = { ...project, ...existing, frontmatter: { ...project.frontmatter, ...existing.frontmatter } };
      } catch (error) {
        toast(`加载项目失败：${error.message}`, { type: 'error' });
        return;
      }
    }
    const fm = project.frontmatter;
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <div class="field-row">
        <div class="field">
          <label class="field-label" for="pe-title">项目名</label>
          <input class="input" type="text" id="pe-title" autocomplete="off">
        </div>
        <div class="field">
          <label class="field-label" for="pe-slug">文件名（不含 .md）</label>
          <input class="input" type="text" id="pe-slug" placeholder="留空按项目名生成" autocomplete="off">
        </div>
      </div>
      <div class="field">
        <label class="field-label" for="pe-description">一句话简介</label>
        <input class="input" type="text" id="pe-description" autocomplete="off">
      </div>
      <div class="field-grid-3">
        <div class="field">
          <label class="field-label" for="pe-url">项目主页 URL</label>
          <input class="input input-sm" type="text" id="pe-url" placeholder="https://">
        </div>
        <div class="field">
          <label class="field-label" for="pe-repo">GitHub Repo</label>
          <input class="input input-sm" type="text" id="pe-repo" placeholder="https://github.com/…">
        </div>
        <div class="field">
          <label class="field-label" for="pe-cnb">CNB 镜像</label>
          <input class="input input-sm" type="text" id="pe-cnb" placeholder="https://cnb.cool/…">
        </div>
      </div>
      <div class="field-grid-3">
        <div class="field">
          <label class="field-label" for="pe-icon">图标 icon</label>
          <input class="input input-sm" type="text" id="pe-icon" placeholder="material-symbols:…">
        </div>
        <div class="field">
          <label class="field-label" for="pe-status">状态</label>
          <select class="select select-sm" id="pe-status">
            <option value="active">活跃 active</option>
            <option value="wip">开发中 wip</option>
            <option value="archived">已归档 archived</option>
          </select>
        </div>
        <div class="field">
          <label class="field-label" for="pe-order">排序 order（越小越前）</label>
          <input class="input input-sm" type="number" id="pe-order" placeholder="可选">
        </div>
      </div>
      <div class="field-row">
        <div class="field">
          <label class="field-label" for="pe-logo">Logo 路径</label>
          <input class="input input-sm" type="text" id="pe-logo" placeholder="/projects/…/logo.webp">
        </div>
        <div class="field">
          <label class="field-label" for="pe-published">发布日期</label>
          <input class="input input-sm" type="date" id="pe-published">
        </div>
      </div>
      <div id="pe-image-field"></div>
      <div class="field">
        <label class="field-label">标签</label>
        <div id="pe-tags"></div>
      </div>
      <div style="display:flex;gap:18px;flex-wrap:wrap;">
        <label class="switch"><input type="checkbox" id="pe-featured"><span class="switch-track"></span><span>精选 featured</span></label>
        <label class="switch"><input type="checkbox" id="pe-draft"><span class="switch-track"></span><span>草稿</span></label>
      </div>
      <div class="field">
        <label class="field-label" for="pe-content">正文（Markdown，详情页展示）</label>
        <textarea class="textarea textarea-mono" id="pe-content" rows="8"></textarea>
      </div>
      <div class="field">
        <span class="field-label">正文预览</span>
        <div class="md-body" id="pe-preview" style="max-height:180px;overflow:auto;padding:10px;border:1px solid var(--border);border-radius:12px;background:var(--bg-soft);"></div>
      </div>
    `;
    wrap.querySelector('#pe-title').value = fm.title || '';
    wrap.querySelector('#pe-slug').value = project.slug || '';
    wrap.querySelector('#pe-description').value = fm.description || '';
    wrap.querySelector('#pe-url').value = fm.url || '';
    wrap.querySelector('#pe-repo').value = fm.repo || '';
    wrap.querySelector('#pe-cnb').value = fm.cnb || '';
    wrap.querySelector('#pe-icon').value = fm.icon || '';
    wrap.querySelector('#pe-status').value = fm.status || 'active';
    wrap.querySelector('#pe-order').value = fm.order != null ? String(fm.order) : '';
    wrap.querySelector('#pe-logo').value = fm.logo || '';
    wrap.querySelector('#pe-published').value = toDateInput(fm.published);
    wrap.querySelector('#pe-featured').checked = Boolean(fm.featured);
    wrap.querySelector('#pe-draft').checked = Boolean(fm.draft);
    const contentEl = wrap.querySelector('#pe-content');
    contentEl.value = project.content || '';
    const previewEl = wrap.querySelector('#pe-preview');
    const renderPreview = () => { previewEl.innerHTML = renderMarkdown(contentEl.value); };
    contentEl.addEventListener('input', renderPreview);
    renderPreview();
    const tagInput = createTagInput({ placeholder: '回车添加标签' });
    wrap.querySelector('#pe-tags').appendChild(tagInput.element);
    tagInput.setTags(fm.tags || []);
    const imageField = createImageField({ value: fm.image || '', onUploadLabel: '上传封面' });
    wrap.querySelector('#pe-image-field').appendChild(imageField.element);

    const result = await openModal({
      title: slug ? `编辑项目 · ${slug}.md` : '新建项目',
      content: wrap,
      wide: true,
      confirmText: slug ? '保存' : '创建',
      onConfirm() {
        const title = wrap.querySelector('#pe-title').value.trim();
        if (!title) {
          toast('请填写项目名', { type: 'warning' });
          wrap.querySelector('#pe-title').focus();
          return { ok: false };
        }
        const orderRaw = wrap.querySelector('#pe-order').value.trim();
        const published = wrap.querySelector('#pe-published').value;
        const payload = {
          title,
          description: wrap.querySelector('#pe-description').value.trim(),
          url: wrap.querySelector('#pe-url').value.trim(),
          repo: wrap.querySelector('#pe-repo').value.trim(),
          cnb: wrap.querySelector('#pe-cnb').value.trim(),
          icon: wrap.querySelector('#pe-icon').value.trim() || 'material-symbols:rocket-launch-outline-rounded',
          logo: wrap.querySelector('#pe-logo').value.trim(),
          image: imageField.getValue(),
          tags: tagInput.getTags(),
          status: wrap.querySelector('#pe-status').value,
          featured: wrap.querySelector('#pe-featured').checked,
          draft: wrap.querySelector('#pe-draft').checked,
          order: orderRaw === '' ? null : Number(orderRaw),
          content: contentEl.value,
        };
        if (published) payload.published = new Date(`${published}T00:00:00`).toISOString();
        const newSlug = wrap.querySelector('#pe-slug').value.trim();
        if (!slug && newSlug) payload.slug = newSlug;
        if (slug && newSlug && newSlug !== slug) payload.newSlug = newSlug;
        return { ok: true, payload };
      },
    });
    if (!result.ok) return;
    try {
      if (slug) await api.patch(`/projects/${encodeURIComponent(slug)}.md`, result.payload);
      else await api.post('/projects', result.payload);
      toast(slug ? '项目已保存' : '项目已创建', { type: 'success' });
      await load();
    } catch (error) {
      toast(`保存失败：${error.message}`, { type: 'error', duration: 5000 });
    }
  };

  root.addEventListener('click', async (event) => {
    const actionEl = event.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;
    if (action === 'new-project') {
      openEditor();
      return;
    }
    if (action === 'clear') {
      state.search = '';
      state.status = '';
      state.draft = '';
      searchEl.value = '';
      statusEl.value = '';
      draftEl.value = '';
      load();
      return;
    }
    if (action === 'retry') {
      load();
      return;
    }
    const card = event.target.closest('.project-card');
    const slug = card?.dataset.slug;
    if (!slug) return;
    const item = state.items.find((p) => p.slug === slug);
    try {
      switch (action) {
        case 'edit':
          openEditor(slug);
          break;
        case 'toggle-featured':
          await api.patch(`/projects/${encodeURIComponent(slug)}.md/toggle-featured`, { featured: !item?.frontmatter.featured });
          await load();
          toast(item?.frontmatter.featured ? '已取消精选' : '已设为精选', { type: 'success' });
          break;
        case 'toggle-draft':
          await api.patch(`/projects/${encodeURIComponent(slug)}.md/toggle-draft`, { draft: !item?.frontmatter.draft });
          await load();
          toast(item?.frontmatter.draft ? '已发布' : '已转为草稿', { type: 'success' });
          break;
        case 'delete': {
          const ok = await confirmDialog({
            title: '删除项目',
            message: `确认删除「${item?.frontmatter.title || slug}」？`,
            note: `${slug}.md`,
            confirmText: '删除',
            danger: true,
          });
          if (!ok) break;
          const result = await api.delete(`/projects/${encodeURIComponent(slug)}.md`);
          await load();
          toast('项目已删除', {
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

  let timer;
  searchEl.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      state.search = searchEl.value.trim();
      load();
    }, 300);
  });
  statusEl.addEventListener('change', () => {
    state.status = statusEl.value;
    load();
  });
  draftEl.addEventListener('change', () => {
    state.draft = draftEl.value;
    load();
  });

  await load();
  return {};
}
