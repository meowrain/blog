// 关于页 (about): single Markdown document with metadata + live preview.

import {
  api, icon, escapeHtml, toast, confirmDialog, navigate, toDateInput, fromDateTimeLocal,
} from '../core.js';
import { renderMarkdown } from '../markdown.js';

export async function mount(root, ctx) {
  ctx.setBreadcrumb([{ label: '关于页' }]);
  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">关于页</h1>
        <p class="page-sub">src/content/about/about.md · 渲染到 /about/</p>
      </div>
      <div class="head-actions">
        <span class="dirty-dot" id="about-dirty" hidden>● 未保存</span>
        <button type="button" class="btn btn-sm" data-action="back">${icon('chevronLeft', 14)}<span>返回</span></button>
        <button type="button" class="btn btn-primary btn-sm" data-action="save" id="about-save">${icon('save', 14)}<span>保存</span></button>
      </div>
    </div>
    <div class="about-layout">
      <aside class="card card-pad" style="display:flex;flex-direction:column;gap:14px;">
        <div class="card-title">页面信息</div>
        <div class="field">
          <label class="field-label" for="about-title">标题 title</label>
          <input class="input" type="text" id="about-title" autocomplete="off">
        </div>
        <div class="field">
          <label class="field-label" for="about-description">描述 description</label>
          <textarea class="textarea" id="about-description" rows="3" placeholder="显示在 /about/ 简介里"></textarea>
        </div>
        <div class="field">
          <label class="field-label" for="about-updated">更新日期 updated</label>
          <input class="input" type="date" id="about-updated">
        </div>
        <p class="field-hint" id="about-status">加载中…</p>
      </aside>
      <section class="editor-split" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr);">
        <div class="editor-pane-input">
          <div class="editor-preview-head">${icon('edit', 13)}<span>Markdown 正文</span></div>
          <textarea class="editor-textarea" id="about-content" spellcheck="false" placeholder="用 Markdown 编写关于页正文…"></textarea>
        </div>
        <div class="editor-pane-preview">
          <div class="editor-preview-head">${icon('eye', 13)}<span>实时预览</span></div>
          <div class="editor-preview md-body" id="about-preview"></div>
        </div>
      </section>
    </div>
  `;

  const titleEl = root.querySelector('#about-title');
  const descEl = root.querySelector('#about-description');
  const updatedEl = root.querySelector('#about-updated');
  const contentEl = root.querySelector('#about-content');
  const previewEl = root.querySelector('#about-preview');
  const statusEl = root.querySelector('#about-status');
  const dirtyEl = root.querySelector('#about-dirty');
  const saveBtn = root.querySelector('#about-save');

  let baseline = '';
  let savedDate = null;
  let saving = false;

  const snapshot = () => JSON.stringify({
    title: titleEl.value,
    description: descEl.value,
    updated: updatedEl.value,
    content: contentEl.value,
  });
  const markClean = () => {
    baseline = snapshot();
    dirtyEl.hidden = true;
  };
  const markDirty = () => {
    dirtyEl.hidden = snapshot() === baseline;
  };
  const renderPreview = () => {
    previewEl.innerHTML = renderMarkdown(contentEl.value);
  };

  const load = async () => {
    try {
      const data = await api.get('/about');
      const fm = data.frontmatter || {};
      titleEl.value = fm.title || '';
      descEl.value = fm.description || '';
      updatedEl.value = toDateInput(fm.updated);
      savedDate = updatedEl.value;
      contentEl.value = data.content ?? '';
      statusEl.textContent = data.exists
        ? `已存在 · 最近修改 ${new Date(data.mtimeMs || Date.now()).toLocaleString('zh-CN')}`
        : '尚未创建 about.md，保存后将新建';
      renderPreview();
      markClean();
    } catch (error) {
      statusEl.textContent = `加载失败：${error.message}`;
    }
  };

  const save = async () => {
    if (saving) return;
    saving = true;
    saveBtn.disabled = true;
    const original = saveBtn.innerHTML;
    saveBtn.innerHTML = '<span>保存中…</span>';
    try {
      const payload = {
        title: titleEl.value.trim(),
        description: descEl.value.trim(),
        content: contentEl.value,
        updated: updatedEl.value ? fromDateTimeLocal(`${updatedEl.value}T00:00`) : null,
      };
      const result = await api.put('/about', payload);
      savedDate = toDateInput(result.frontmatter?.updated);
      statusEl.textContent = '已保存';
      markClean();
      toast('关于页已保存', { type: 'success' });
    } catch (error) {
      toast(`保存失败：${error.message}`, { type: 'error', duration: 5000 });
    } finally {
      saving = false;
      saveBtn.disabled = false;
      saveBtn.innerHTML = original;
    }
  };

  [titleEl, descEl, updatedEl].forEach((el) => el.addEventListener('input', markDirty));
  contentEl.addEventListener('input', () => {
    markDirty();
    renderPreview();
  });

  const onKeydown = (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      save();
    }
  };
  document.addEventListener('keydown', onKeydown);

  root.addEventListener('click', async (event) => {
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (action === 'save') save();
    if (action === 'back') {
      if (snapshot() !== baseline) {
        const ok = await confirmDialog({
          title: '放弃未保存的更改？',
          message: '关于页有未保存的更改，离开后将丢失。',
          confirmText: '放弃并离开',
          cancelText: '继续编辑',
          danger: true,
        });
        if (!ok) return;
      }
      history.length > 1 ? history.back() : navigate('dashboard');
    }
  });

  const onBeforeUnload = (event) => {
    if (snapshot() !== baseline) {
      event.preventDefault();
      event.returnValue = '';
    }
  };
  window.addEventListener('beforeunload', onBeforeUnload);

  await load();

  return {
    cleanup() {
      document.removeEventListener('keydown', onKeydown);
      window.removeEventListener('beforeunload', onBeforeUnload);
    },
  };
}

export { escapeHtml };
