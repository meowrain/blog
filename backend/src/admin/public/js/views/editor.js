// Full-page article editor: Markdown split pane + live preview, metadata panel,
// dirty tracking, Ctrl/Cmd+S, toolbar, image paste/drag upload, cover preview.

import {
  api, icon, escapeHtml, navigate, toast, confirmDialog, formatCategoryDisplay, categoryList,
  toDateTimeLocal, fromDateTimeLocal, parseTags, uploadImageFile, imageAlt, uploadState,
} from '../core.js';
import { renderMarkdown, markdownExcerpt } from '../markdown.js';
import { renderMarkdownToolbar, createMarkdownEditor } from '../markdown-editor.js';
import { createTagInput, createImageField, ensureDatalist, metaDatalists } from '../fields.js';

const LANG_OPTIONS = [
  { value: '', label: '默认（继承站点）' },
  { value: 'zh_CN', label: '简体中文 zh_CN' },
  { value: 'zh_TW', label: '繁體中文 zh_TW' },
  { value: 'en', label: 'English en' },
  { value: 'ja', label: '日本語 ja' },
  { value: 'ko', label: '한국어 ko' },
];


export async function mount(root, ctx, params) {
  const isNew = params.get('new') === '1';
  const path = params.get('path') || '';

  ctx.setBreadcrumb([{ label: '文章', view: 'articles' }, { label: isNew ? '新建' : path || '编辑' }]);

  root.innerHTML = `
    <div class="editor-page">
      <div class="editor-topbar">
        <button type="button" class="btn btn-sm btn-ghost" data-action="back">${icon('chevronLeft', 14)}<span>返回</span></button>
        <div class="editor-heading">
          <h1 id="ed-heading">${isNew ? '新建文章' : '编辑文章'}</h1>
          <div class="editor-path" id="ed-path">${isNew ? '尚未保存 · 保存后根据标题与分类生成路径' : escapeHtml(path)}</div>
        </div>
        <span class="dirty-dot" id="dirty-hint" hidden>● 未保存</span>
        <button type="button" class="btn btn-sm" data-action="preview-mode">${icon('eye', 14)}<span>阅读预览</span></button>
        <button type="button" class="btn btn-sm btn-primary" data-action="save" id="save-btn">${icon('save', 14)}<span>${isNew ? '创建' : '保存'}</span></button>
      </div>

      <div class="editor-layout" id="editor-layout">
        <div class="editor-main">
          <input type="text" class="editor-title-input" id="ed-title" placeholder="文章标题…" autocomplete="off" required>
          <div class="editor-split" id="editor-split">
            <div class="editor-pane-input">
              <div class="md-toolbar" id="md-toolbar">
                ${renderMarkdownToolbar()}
              </div>
              <textarea class="editor-textarea" id="ed-content" spellcheck="false" placeholder="在这里输入 Markdown 正文…"></textarea>
              <input type="file" id="ed-image-input" accept="image/*" multiple hidden>
            </div>
            <div class="editor-pane-preview">
              <div class="editor-preview-head">${icon('eye', 13)}<span>实时预览</span></div>
              <div class="editor-preview md-body" id="ed-preview"></div>
            </div>
          </div>
        </div>

        <aside class="editor-meta-panel" id="editor-meta">
          <div class="meta-section-title">分类与标签</div>
          <div class="field">
            <label class="field-label" for="ed-category">分类</label>
            <input class="input" type="text" id="ed-category" list="shared-category-list" placeholder="例如：Java > JUC" autocomplete="off">
            <span class="field-hint">多级分类用 <code>&gt;</code> 或 <code>/</code> 分隔；多个分类用逗号分隔</span>
          </div>
          <div class="field">
            <label class="field-label">标签</label>
            <div id="ed-tags"></div>
          </div>

          <div class="meta-section-title">状态与时间</div>
          <div class="field-row">
            <div class="field">
              <label class="field-label" for="ed-published">发布时间</label>
              <input class="input input-sm" type="datetime-local" id="ed-published">
            </div>
            <div class="field">
              <label class="field-label" for="ed-updated">更新时间</label>
              <input class="input input-sm" type="datetime-local" id="ed-updated">
            </div>
          </div>
          <div class="field">
            <label class="field-label" for="ed-lang">语言</label>
            <select class="select select-sm" id="ed-lang"></select>
          </div>
          <div style="display:flex;gap:16px;flex-wrap:wrap;">
            <label class="switch"><input type="checkbox" id="ed-draft"><span class="switch-track"></span><span>草稿</span></label>
            <label class="switch"><input type="checkbox" id="ed-pinned"><span class="switch-track"></span><span>置顶</span></label>
          </div>

          <div class="meta-section-title">系列</div>
          <div class="field">
            <label class="field-label" for="ed-series">系列名</label>
            <input class="input input-sm" type="text" id="ed-series" list="ed-series-list" placeholder="留空表示不属于任何系列" autocomplete="off">
            <datalist id="ed-series-list"></datalist>
          </div>
          <div class="field-row">
            <div class="field">
              <label class="field-label" for="ed-series-order">章节序号</label>
              <input class="input input-sm" type="number" min="1" step="1" id="ed-series-order" placeholder="可选">
            </div>
            <div class="field">
              <label class="field-label" for="ed-series-total">计划总章数</label>
              <input class="input input-sm" type="number" min="1" step="1" id="ed-series-total" placeholder="可选">
            </div>
          </div>

          <div class="meta-section-title">封面与摘要</div>
          <div id="ed-image-field"></div>
          <div class="field">
            <label class="field-label" for="ed-thumb">列表缩略图 thumb</label>
            <input class="input input-sm" type="text" id="ed-thumb" placeholder="/covers/…（可选）" autocomplete="off">
          </div>
          <div class="field">
            <label class="field-label" for="ed-description">摘要 description</label>
            <textarea class="textarea" id="ed-description" rows="3" placeholder="用于列表卡片与 SEO 描述"></textarea>
          </div>
        </aside>
      </div>
    </div>
  `;

  const dom = {
    heading: root.querySelector('#ed-heading'),
    path: root.querySelector('#ed-path'),
    dirtyHint: root.querySelector('#dirty-hint'),
    layout: root.querySelector('#editor-layout'),
    split: root.querySelector('#editor-split'),
    title: root.querySelector('#ed-title'),
    content: root.querySelector('#ed-content'),
    preview: root.querySelector('#ed-preview'),
    category: root.querySelector('#ed-category'),
    published: root.querySelector('#ed-published'),
    updated: root.querySelector('#ed-updated'),
    lang: root.querySelector('#ed-lang'),
    draft: root.querySelector('#ed-draft'),
    pinned: root.querySelector('#ed-pinned'),
    series: root.querySelector('#ed-series'),
    seriesOrder: root.querySelector('#ed-series-order'),
    seriesTotal: root.querySelector('#ed-series-total'),
    thumb: root.querySelector('#ed-thumb'),
    description: root.querySelector('#ed-description'),
    saveBtn: root.querySelector('#save-btn'),
    imageInput: root.querySelector('#ed-image-input'),
    toolbar: root.querySelector('#md-toolbar'),
  };

  dom.lang.innerHTML = LANG_OPTIONS.map((o) => `<option value="${o.value}">${escapeHtml(o.label)}</option>`).join('');

  const tagInput = createTagInput({ placeholder: '输入后回车添加', datalistId: 'shared-tag-list' });
  root.querySelector('#ed-tags').appendChild(tagInput.element);

  const imageField = createImageField({ onChange: () => markDirty() });
  root.querySelector('#ed-image-field').appendChild(imageField.element);

  let editorPath = isNew ? null : path;
  let saving = false;
  let baseline = '';

  const snapshot = () => JSON.stringify({
    title: dom.title.value,
    content: dom.content.value,
    category: dom.category.value,
    tags: tagInput.getTags(),
    published: dom.published.value,
    updated: dom.updated.value,
    lang: dom.lang.value,
    draft: dom.draft.checked,
    pinned: dom.pinned.checked,
    series: dom.series.value,
    seriesOrder: dom.seriesOrder.value,
    seriesTotal: dom.seriesTotal.value,
    thumb: dom.thumb.value,
    description: dom.description.value,
    image: imageField.getValue(),
  });

  const isDirty = () => snapshot() !== baseline;
  const markClean = () => {
    baseline = snapshot();
    dom.dirtyHint.hidden = true;
  };
  const markDirty = () => {
    dom.dirtyHint.hidden = !isDirty();
  };

  const editor = createMarkdownEditor({
    split: dom.split,
    textarea: dom.content,
    preview: dom.preview,
    toolbar: dom.toolbar,
    imageInput: dom.imageInput,
    metaPanel: root.querySelector('#editor-meta'),
    onDirty: () => markDirty(),
  });
  const { renderPreview, runAction, insertImageFiles } = editor;

  // --- fill from server ----------------------------------------------------

  const fill = async (article) => {
    const fm = article.frontmatter || {};
    editorPath = article.path;
    dom.heading.textContent = '编辑文章';
    dom.path.textContent = article.path;
    dom.title.value = fm.title || '';
    dom.content.value = article.content ?? '';
    const cats = categoryList(fm.category).map((c) => formatCategoryDisplay(c)).join(', ');
    dom.category.value = cats;
    tagInput.setTags(fm.tags || []);
    dom.published.value = toDateTimeLocal(fm.published);
    dom.updated.value = toDateTimeLocal(fm.updated);
    dom.lang.value = LANG_OPTIONS.some((o) => o.value === fm.lang) ? fm.lang : '';
    dom.draft.checked = Boolean(fm.draft);
    dom.pinned.checked = Boolean(fm.pinned);
    dom.series.value = fm.series || '';
    dom.seriesOrder.value = fm.seriesOrder != null ? String(fm.seriesOrder) : '';
    dom.seriesTotal.value = fm.seriesTotal != null ? String(fm.seriesTotal) : '';
    dom.thumb.value = fm.thumb || '';
    dom.description.value = fm.description || '';
    imageField.setValue(fm.image || '');
    renderPreview();
    markClean();
  };

  // --- save ----------------------------------------------------------------

  const buildPayload = () => {
    const rawCategory = dom.category.value.trim();
    // Comma separates multiple categories; each may be `A > B` or `A/B`.
    const categoryValues = rawCategory ? rawCategory.split(/[,，]/).map((c) => formatCategoryDisplay(c)).filter(Boolean) : [];
    const primaryRaw = categoryValues[0] || '';
    const primaryPath = primaryRaw.replace(/ > /g, '/');
    const tags = tagInput.getTags();
    const payload = {
      title: dom.title.value.trim(),
      category: categoryValues.length > 1 ? categoryValues : primaryRaw,
      tags,
      image: imageField.getValue(),
      thumb: dom.thumb.value.trim(),
      description: dom.description.value.trim(),
      lang: dom.lang.value,
      draft: dom.draft.checked,
      pinned: dom.pinned.checked,
      series: dom.series.value.trim(),
      content: dom.content.value,
      updated: fromDateTimeLocal(dom.updated.value),
    };
    const published = fromDateTimeLocal(dom.published.value);
    if (published) payload.published = published;
    const order = dom.seriesOrder.value.trim();
    payload.seriesOrder = order === '' ? null : Number(order);
    const total = dom.seriesTotal.value.trim();
    payload.seriesTotal = total === '' ? null : Number(total);
    return { payload, primaryPath };
  };

  const save = async () => {
    if (saving) return;
    if (!dom.title.value.trim()) {
      toast('请填写标题', { type: 'warning' });
      dom.title.focus();
      return;
    }
    const { payload, primaryPath } = buildPayload();
    if (payload.seriesOrder !== null && (!Number.isFinite(payload.seriesOrder) || payload.seriesOrder < 1)) {
      toast('章节序号需要是正整数', { type: 'warning' });
      dom.seriesOrder.focus();
      return;
    }
    if (payload.seriesTotal !== null && (!Number.isInteger(payload.seriesTotal) || payload.seriesTotal < 1)) {
      toast('计划总章数需要是正整数', { type: 'warning' });
      dom.seriesTotal.focus();
      return;
    }

    saving = true;
    dom.saveBtn.disabled = true;
    const original = dom.saveBtn.innerHTML;
    dom.saveBtn.innerHTML = `<span>${editorPath ? '保存中…' : '创建中…'}</span>`;

    try {
      if (editorPath) {
        const result = await api.patch(`/articles/${encodeURIComponent(editorPath)}`, {
          ...payload,
          newCategory: primaryPath,
        });
        if (result?.path && result.path !== editorPath) {
          editorPath = result.path;
          dom.path.textContent = result.path;
          history.replaceState(null, '', `#/editor?path=${encodeURIComponent(result.path)}`);
        }
        markClean();
        toast('文章已保存', { type: 'success' });
      } else {
        const result = await api.post('/articles', payload);
        editorPath = result.path;
        dom.heading.textContent = '编辑文章';
        dom.path.textContent = result.path;
        dom.saveBtn.innerHTML = `${icon('save', 14)}<span>保存</span>`;
        markClean();
        history.replaceState(null, '', `#/editor?path=${encodeURIComponent(result.path)}`);
        toast(`文章已创建：${result.path}`, { type: 'success', duration: 4000 });
      }
      ctx.refreshMeta?.();
    } catch (error) {
      toast(`保存失败：${error.message}`, { type: 'error', duration: 6000 });
    } finally {
      saving = false;
      dom.saveBtn.disabled = false;
      if (dom.saveBtn.innerHTML === `<span>${editorPath ? '保存中…' : '创建中…'}</span>`) dom.saveBtn.innerHTML = original;
    }
  };

  // --- events --------------------------------------------------------------

  [
    dom.title, dom.category, dom.published, dom.updated, dom.lang, dom.series, dom.seriesOrder,
    dom.seriesTotal, dom.thumb, dom.description,
  ].forEach((el) => el.addEventListener('input', markDirty));
  dom.draft.addEventListener('change', markDirty);
  dom.pinned.addEventListener('change', markDirty);
  dom.lang.addEventListener('change', markDirty);
  tagInput.element.addEventListener('change', markDirty);
  dom.title.addEventListener('input', () => {
    if (!editorPath) dom.heading.textContent = dom.title.value.trim() || '新建文章';
  });

  root.addEventListener('click', (event) => {
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (action === 'save') save();
    if (action === 'back') attemptLeave();
    if (action === 'preview-mode') {
      openReadingPreview();
    }
  });

  // Keyboard shortcuts
  const onKeydown = (event) => {
    const mod = event.metaKey || event.ctrlKey;
    if (mod && event.key.toLowerCase() === 's') {
      event.preventDefault();
      save();
      return;
    }
    if (mod && event.key.toLowerCase() === 'k' && document.activeElement === dom.content) {
      event.preventDefault();
      runAction('link');
      return;
    }
    if (mod && ['b', 'i'].includes(event.key.toLowerCase()) && document.activeElement === dom.content) {
      event.preventDefault();
      runAction(event.key.toLowerCase() === 'b' ? 'bold' : 'italic');
    }
  };
  document.addEventListener('keydown', onKeydown);

  const onBeforeUnload = (event) => {
    if (isDirty()) {
      event.preventDefault();
      event.returnValue = '';
    }
  };
  window.addEventListener('beforeunload', onBeforeUnload);

  const attemptLeave = async () => {
    if (isDirty()) {
      const ok = await confirmDialog({
        title: '放弃未保存的更改？',
        message: '当前文章有未保存的更改，离开后这些更改将丢失。',
        confirmText: '放弃并离开',
        cancelText: '继续编辑',
        danger: true,
      });
      if (!ok) return;
    }
    cleanup();
    history.length > 1 ? history.back() : navigate('articles');
  };

  const cleanup = () => {
    editor.destroy();
    document.removeEventListener('keydown', onKeydown);
    window.removeEventListener('beforeunload', onBeforeUnload);
  };

  const openReadingPreview = async () => {
    // Reading preview: render current editor content in a wide modal styled like the blog page.
    const body = document.createElement('div');
    const meta = {
      title: dom.title.value.trim() || '无标题',
      category: dom.category.value.trim(),
      tags: tagInput.getTags(),
      date: dom.published.value,
      draft: dom.draft.checked,
      series: dom.series.value.trim(),
      seriesOrder: dom.seriesOrder.value.trim(),
    };
    body.innerHTML = `
      <div style="max-width:720px;margin:0 auto;width:100%;">
        <h1 style="font-size:26px;font-weight:750;margin:0 0 8px;">${escapeHtml(meta.title)}</h1>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px;font-size:12.5px;color:var(--text-3);align-items:center;">
          ${meta.date ? `<span>${escapeHtml(new Date(meta.date).toLocaleString('zh-CN'))}</span>` : ''}
          ${meta.category ? `<span>· ${escapeHtml(formatCategoryDisplay(meta.category))}</span>` : ''}
          ${meta.draft ? '<span class="badge badge-warning">草稿</span>' : '<span class="badge badge-success">已发布</span>'}
          ${meta.series ? `<span class="badge badge-info">${escapeHtml(meta.series)}${meta.seriesOrder ? ` #${meta.seriesOrder}` : ''}</span>` : ''}
          ${meta.tags.map((t) => `<span class="chip">${escapeHtml(t)}</span>`).join('')}
        </div>
        <div class="md-body" id="reading-preview-body"></div>
      </div>`;
    body.querySelector('#reading-preview-body').innerHTML = renderMarkdown(dom.content.value);
    openModal({
      title: '阅读预览（贴近博客渲染）',
      content: body,
      wide: true,
      confirmText: '关闭',
      hideCancel: true,
    });
  };

  // --- init ----------------------------------------------------------------

  // Datalists for categories/tags/series.
  try {
    const [categories, tags, sample] = await Promise.all([
      api.get('/categories'),
      api.get('/tags'),
      api.get('/articles?limit=100&sortBy=published&order=desc'),
    ]);
    metaDatalists({
      categories: categories || [],
      tags: tags || [],
    });
    const seriesSet = new Set();
    for (const item of sample?.data || []) if (item.series) seriesSet.add(item.series);
    root.querySelector('#ed-series-list').innerHTML = Array.from(seriesSet)
      .sort((a, b) => a.localeCompare(b, 'zh-CN'))
      .map((s) => `<option value="${escapeHtml(s)}"></option>`)
      .join('');
  } catch {
    /* best effort */
  }

  if (isNew) {
    dom.published.value = toDateTimeLocal(new Date().toISOString());
    dom.title.value = ctx.pendingNewTitle || '';
    if (ctx.pendingNewCategory) dom.category.value = formatCategoryDisplay(ctx.pendingNewCategory);
    renderPreview();
    markClean();
    dom.title.focus();
  } else if (path) {
    root.querySelector('#ed-content').value = '加载中…';
    try {
      const article = await api.get(`/articles/${encodeURIComponent(path)}`);
      await fill(article);
      dom.title.focus();
    } catch (error) {
      root.innerHTML = `<div class="card error-state"><div class="empty-icon">${icon('alert', 22)}</div><div class="empty-title">加载文章失败</div><div>${escapeHtml(error.message)}</div><button type="button" class="btn btn-sm" data-action="retry">重试</button></div>`;
      root.querySelector('[data-action="retry"]').addEventListener('click', () => mount(root, ctx, params));
    }
  }

  return { cleanup };
}
