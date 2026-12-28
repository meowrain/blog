// Shared Markdown editor pane: toolbar, hotkey actions, live preview and
// image paste / drag / pick upload. Used by the article editor and note editor.

import { icon, escapeHtml, toast, openModal, uploadState, uploadImageFile, imageAlt } from './core.js';
import { renderMarkdown } from './markdown.js';

export const MARKDOWN_TOOLBAR = [
  { action: 'h2', icon: 'heading', title: '标题（H2）' },
  { action: 'bold', icon: 'bold', title: '加粗 (Ctrl/Cmd+B)' },
  { action: 'italic', icon: 'italic', title: '斜体 (Ctrl/Cmd+I)' },
  { action: 'strike', icon: 'strike', title: '删除线' },
  { action: 'code', icon: 'code', title: '行内代码' },
  { action: 'codeblock', icon: 'terminal', title: '代码块' },
  { divider: true },
  { action: 'quote', icon: 'quote', title: '引用' },
  { action: 'ul', icon: 'list', title: '无序列表' },
  { action: 'ol', icon: 'listOrdered', title: '有序列表' },
  { action: 'table', icon: 'table', title: '插入表格' },
  { action: 'hr', icon: 'hr', title: '分隔线' },
  { divider: true },
  { action: 'link', icon: 'link', title: '插入链接 (Ctrl/Cmd+K)' },
  { action: 'image', icon: 'image', title: '插入图片' },
  { divider: true },
  { action: 'preview', icon: 'eye', title: '切换预览模式', text: true },
  { action: 'zen', icon: 'settings', title: '专注模式（隐藏元数据面板）', text: true },
];

export function renderMarkdownToolbar() {
  return MARKDOWN_TOOLBAR.map((t) => (t.divider
    ? '<span class="md-tool-divider"></span>'
    : `<button type="button" class="md-tool${t.text ? ' md-tool-text' : ''}" data-md="${t.action}" title="${escapeHtml(t.title)}">${icon(t.icon, 15)}${t.text ? `<span>${escapeHtml(t.title.split('（')[0].replace('切换预览模式', '预览'))}</span>` : ''}</button>`)).join('');
}

/**
 * Wire a textarea + preview + toolbar + hidden file input into a Markdown editor.
 * `onDirty` is called whenever the textarea content changes by user input.
 */
export function createMarkdownEditor({
  split,
  textarea,
  preview,
  toolbar,
  imageInput,
  metaPanel,
  onDirty = () => {},
}) {
  let previewMode = 'split'; // split | preview | edit
  let previewTimer = null;

  const renderPreview = () => {
    preview.innerHTML = renderMarkdown(textarea.value);
  };

  const schedulePreview = () => {
    if (previewTimer) return;
    previewTimer = setTimeout(() => {
      previewTimer = null;
      renderPreview();
    }, 120);
  };

  const setPreviewMode = (mode) => {
    previewMode = mode;
    split.classList.toggle('preview-only', mode === 'preview');
    split.classList.toggle('edit-only', mode === 'edit');
    const button = toolbar.querySelector('[data-md="preview"]');
    if (button) {
      button.classList.toggle('active', mode !== 'split');
      const label = button.querySelector('span');
      if (label) label.textContent = mode === 'split' ? '预览' : '分屏';
    }
  };

  const selection = () => {
    const start = textarea.selectionStart ?? 0;
    const end = textarea.selectionEnd ?? start;
    return { start, end, text: textarea.value.slice(start, end), value: textarea.value };
  };

  const replaceRange = (start, end, text, selectFrom, selectTo) => {
    const value = textarea.value;
    textarea.value = value.slice(0, start) + text + value.slice(end);
    const from = selectFrom ?? start + text.length;
    const to = selectTo ?? from;
    textarea.setSelectionRange(from, to);
    textarea.focus();
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  };

  const wrapSelection = (before, after, placeholder) => {
    const { start, end, text } = selection();
    const content = text || placeholder;
    replaceRange(start, end, `${before}${content}${after}`, start + before.length, start + before.length + content.length);
  };

  const prefixLines = (prefix, { numbered = false } = {}) => {
    const { start, end, value } = selection();
    const lineStart = value.lastIndexOf('\n', start - 1) + 1;
    const lineEndRaw = value.indexOf('\n', end);
    const lineEnd = lineEndRaw === -1 ? value.length : lineEndRaw;
    const lines = value.slice(lineStart, lineEnd).split('\n');
    const next = lines
      .map((line, index) => `${numbered ? `${index + 1}. ` : prefix}${line}`)
      .join('\n');
    replaceRange(lineStart, lineEnd, next, lineStart, lineStart + next.length);
  };

  const insertAtLine = (text) => {
    const { start, end } = selection();
    replaceRange(start, end, text);
  };

  const insertImageFiles = async (files) => {
    let seq = Date.now();
    for (const file of files) {
      const token = `![图片上传中… #${++seq}]()`;
      const { start, end } = selection();
      replaceRange(start, end, token);
      const insertedAt = start;
      try {
        const data = await uploadImageFile(file);
        const value = textarea.value;
        const at = value.indexOf(token, Math.max(0, insertedAt - 5));
        const idx = at === -1 ? value.indexOf(token) : at;
        if (idx !== -1) {
          const replacement = `![${imageAlt(data.name || file.name || '图片')}](${data.url})`;
          textarea.value = value.slice(0, idx) + replacement + value.slice(idx + token.length);
          textarea.dispatchEvent(new Event('input', { bubbles: true }));
        }
        toast('图片已上传并插入正文', { type: 'success', duration: 2000 });
      } catch (error) {
        const value = textarea.value;
        const idx = value.indexOf(token);
        if (idx !== -1) {
          textarea.value = value.slice(0, idx) + value.slice(idx + token.length);
          textarea.dispatchEvent(new Event('input', { bubbles: true }));
        }
        toast(`图片上传失败：${error.message}`, { type: 'error', duration: 6000 });
      }
    }
  };

  const runAction = async (action) => {
    switch (action) {
      case 'h2':
        prefixLines('## ');
        break;
      case 'bold':
        wrapSelection('**', '**', '加粗文字');
        break;
      case 'italic':
        wrapSelection('*', '*', '斜体文字');
        break;
      case 'strike':
        wrapSelection('~~', '~~', '删除线文字');
        break;
      case 'code':
        wrapSelection('`', '`', 'code');
        break;
      case 'codeblock':
        wrapSelection('\n```\n', '\n```\n', '代码');
        break;
      case 'quote':
        prefixLines('> ');
        break;
      case 'ul':
        prefixLines('- ');
        break;
      case 'ol':
        prefixLines('', { numbered: true });
        break;
      case 'table':
        insertAtLine('\n| 列 1 | 列 2 |\n| --- | --- |\n| 内容 | 内容 |\n');
        break;
      case 'hr':
        insertAtLine('\n---\n');
        break;
      case 'link': {
        const { ok, value } = await openModal({
          title: '插入链接',
          content: `<div class="field"><label class="field-label">链接地址</label><input class="input" id="link-url" placeholder="https://" value="https://"><span class="field-hint">选中的文字会成为链接文本。</span></div>`,
          confirmText: '插入',
          onConfirm(body) {
            const url = body.querySelector('#link-url').value.trim();
            if (!url) return { ok: false };
            return { ok: true, value: url };
          },
        });
        if (ok && value) {
          const { start, end, text } = selection();
          const label = text || '链接文字';
          replaceRange(start, end, `[${label}](${value})`, start + 1, start + 1 + label.length);
        }
        break;
      }
      case 'image': {
        if (uploadState.enabled) {
          imageInput.click();
        } else {
          const { ok, value } = await openModal({
            title: '插入图片',
            content: `<div class="field"><label class="field-label">图片地址</label><input class="input" id="img-url" placeholder="https://…"><span class="field-hint">服务端未配置上传（UPLOAD_ENDPOINT），这里只插入图片 URL。</span></div>`,
            confirmText: '插入',
            onConfirm(body) {
              const url = body.querySelector('#img-url').value.trim();
              if (!url) return { ok: false };
              return { ok: true, value: url };
            },
          });
          if (ok && value) insertAtLine(`![${imageAlt(value)}](${value})`);
        }
        break;
      }
      case 'preview':
        setPreviewMode(previewMode === 'split' ? 'preview' : 'split');
        break;
      case 'zen':
        if (metaPanel?.parentElement) metaPanel.parentElement.classList.toggle('meta-collapsed');
        else metaPanel?.classList.toggle('meta-collapsed');
        toolbar.closest('[data-editor-layout]')?.classList.toggle('meta-collapsed');
        toolbar.querySelector('[data-md="zen"]')?.classList.toggle('active');
        break;
      default:
        break;
    }
  };

  const onInput = () => {
    onDirty();
    schedulePreview();
  };

  const onPaste = (event) => {
    if (!uploadState.enabled) return;
    const files = Array.from(event.clipboardData?.files || []).filter((f) => f.type.startsWith('image/'));
    if (files.length) {
      event.preventDefault();
      insertImageFiles(files);
    }
  };
  const onDragOver = (event) => {
    if (uploadState.enabled && event.dataTransfer?.types?.includes('Files')) event.preventDefault();
  };
  const onDrop = (event) => {
    if (!uploadState.enabled) return;
    const files = Array.from(event.dataTransfer?.files || []).filter((f) => f.type.startsWith('image/'));
    if (files.length) {
      event.preventDefault();
      insertImageFiles(files);
    }
  };
  const onImageInput = () => {
    const files = Array.from(imageInput.files || []);
    imageInput.value = '';
    if (files.length) insertImageFiles(files);
  };
  const onToolbarClick = (event) => {
    const button = event.target.closest('[data-md]');
    if (button) runAction(button.dataset.md);
  };

  textarea.addEventListener('input', onInput);
  textarea.addEventListener('paste', onPaste);
  textarea.addEventListener('dragover', onDragOver);
  textarea.addEventListener('drop', onDrop);
  toolbar.addEventListener('click', onToolbarClick);
  imageInput.addEventListener('change', onImageInput);

  return {
    renderPreview,
    schedulePreview,
    setPreviewMode,
    runAction,
    insertImageFiles,
    selection,
    replaceRange,
    destroy() {
      if (previewTimer) clearTimeout(previewTimer);
      textarea.removeEventListener('input', onInput);
      textarea.removeEventListener('paste', onPaste);
      textarea.removeEventListener('dragover', onDragOver);
      textarea.removeEventListener('drop', onDrop);
      toolbar.removeEventListener('click', onToolbarClick);
      imageInput.removeEventListener('change', onImageInput);
    },
  };
}
