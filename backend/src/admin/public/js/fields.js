// Reusable form helpers: tag input, cover image preview + upload, select lists.

import { icon, escapeHtml, uploadImageFile, imageAlt, toast, uploadState } from './core.js';
import { resolveAssetUrl } from './assets.js';

let datalistSeq = 0;

/** Ensure a shared <datalist> exists for a set of string options; returns its id. */
export function ensureDatalist(values, prefix = 'dl') {
  const id = `shared-${prefix}-list`;
  let datalist = document.getElementById(id);
  if (!datalist) {
    datalist = document.createElement('datalist');
    datalist.id = id;
    document.body.appendChild(datalist);
  }
  datalist.innerHTML = values
    .map((value) => `<option value="${escapeHtml(value)}"></option>`)
    .join('');
  return id;
}

export function metaDatalists(meta) {
  ensureDatalist(meta.categories.map((c) => c.path), 'category');
  ensureDatalist(meta.tags.map((t) => t.name), 'tag');
}

/** Build a tag-input widget element: chips + free text entry. */
export function createTagInput({ initial = [], placeholder = '输入标签后回车', datalistId = '' } = {}) {
  const root = document.createElement('div');
  root.className = 'tag-input';
  root.innerHTML = `<input type="text" autocomplete="off" ${datalistId ? `list="${datalistId}"` : ''}>`;
  const input = root.querySelector('input');
  input.placeholder = placeholder;
  let tags = [];
  const seen = () => new Set(tags.map((t) => t.toLowerCase()));

  const render = () => {
    root.querySelectorAll('.chip').forEach((chip) => chip.remove());
    for (const tag of tags) {
      const chip = document.createElement('span');
      chip.className = 'chip';
      chip.textContent = tag;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.setAttribute('aria-label', `移除 ${tag}`);
      remove.innerHTML = icon('x', 11);
      remove.addEventListener('click', () => {
        tags = tags.filter((t) => t !== tag);
        render();
        root.dispatchEvent(new Event('change', { bubbles: true }));
      });
      chip.appendChild(remove);
      root.insertBefore(chip, input);
    }
  };

  const add = (raw) => {
    const parts = String(raw)
      .split(/[,，]/)
      .map((t) => t.trim())
      .filter(Boolean);
    const existing = seen();
    for (const part of parts) {
      if (!existing.has(part.toLowerCase())) {
        tags.push(part);
        existing.add(part.toLowerCase());
      }
    }
    render();
  };

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ',' || event.key === '，') {
      event.preventDefault();
      if (input.value.trim()) {
        add(input.value);
        input.value = '';
        root.dispatchEvent(new Event('change', { bubbles: true }));
      }
    } else if (event.key === 'Backspace' && input.value === '' && tags.length > 0) {
      tags.pop();
      render();
      root.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
  input.addEventListener('blur', () => {
    if (input.value.trim()) {
      add(input.value);
      input.value = '';
      root.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
  root.addEventListener('click', (event) => {
    if (event.target === root) input.focus();
  });

  if (initial.length) {
    tags = [];
    add(initial.join(','));
  }
  render();

  return {
    element: root,
    getTags() {
      if (input.value.trim()) {
        add(input.value);
        input.value = '';
      }
      return [...tags];
    },
    setTags(next) {
      tags = [];
      add((next || []).join(','));
      render();
    },
  };
}

/** Cover image field: URL text input + preview + upload button + clear. */
export function createImageField({ value = '', placeholder = 'https://… 或 /path', onUploadLabel = '上传封面', onChange = null, srcPrefix = '' } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'field';
  wrap.innerHTML = `
    <span class="field-label">封面图 URL</span>
    <div class="cover-preview" data-role="preview">
      <span class="field-hint">暂无封面预览</span>
    </div>
    <div class="input-group-row" style="display:flex;gap:6px;align-items:center;">
      <input class="input input-sm" type="text" placeholder="${escapeHtml(placeholder)}" data-role="url">
      ${uploadState.enabled ? `<button type="button" class="btn btn-sm" data-role="upload">${icon('upload', 14)}<span>${escapeHtml(onUploadLabel)}</span></button>` : ''}
      <button type="button" class="btn btn-sm btn-ghost" data-role="clear" title="清空封面">${icon('x', 14)}</button>
    </div>
    <input type="file" accept="image/*" hidden data-role="file">
    <span class="field-hint" data-role="upload-hint" ${uploadState.enabled ? 'hidden' : ''}>服务端未配置图片上传（UPLOAD_ENDPOINT），请直接填入图片地址。</span>
  `;
  const urlInput = wrap.querySelector('[data-role="url"]');
  const preview = wrap.querySelector('[data-role="preview"]');
  const fileInput = wrap.querySelector('[data-role="file"]');
  const uploadBtn = wrap.querySelector('[data-role="upload"]');
  let current = value || '';

  const renderPreview = () => {
    const url = resolveAssetUrl(srcPrefix && current && !/^(https?:|data:|\/)/.test(current) ? `${srcPrefix}${current}` : current);
    if (!current) {
      preview.innerHTML = '<span class="field-hint">暂无封面预览</span>';
      return;
    }
    preview.innerHTML = `<img src="${escapeHtml(url)}" alt="封面预览"><div class="cover-error" hidden>封面加载失败，请检查 URL</div>`;
    const img = preview.querySelector('img');
    img.addEventListener('error', () => {
      const err = preview.querySelector('.cover-error');
      if (err) err.hidden = false;
    });
  };

  urlInput.value = current;
  urlInput.addEventListener('input', () => {
    current = urlInput.value.trim();
    renderPreview();
    onChange?.(current);
  });
  wrap.querySelector('[data-role="clear"]').addEventListener('click', () => {
    current = '';
    urlInput.value = '';
    renderPreview();
    onChange?.('');
  });
  if (uploadBtn) {
    uploadBtn.addEventListener('click', async () => {
      fileInput.click();
    });
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      fileInput.value = '';
      if (!file) return;
      const original = uploadBtn.innerHTML;
      uploadBtn.disabled = true;
      uploadBtn.innerHTML = '上传中…';
      try {
        const data = await uploadImageFile(file);
        current = data.url;
        urlInput.value = data.url;
        renderPreview();
        onChange?.(current);
        toast('封面已上传', { type: 'success' });
      } catch (error) {
        toast(`上传失败：${error.message}`, { type: 'error', duration: 5000 });
      } finally {
        uploadBtn.disabled = false;
        uploadBtn.innerHTML = original;
      }
    });
  }
  renderPreview();
  return {
    element: wrap,
    getValue: () => urlInput.value.trim(),
    setValue(next) {
      current = next || '';
      urlInput.value = current;
      renderPreview();
    },
  };
}

/** Track dirty state against a snapshot function. Returns a small controller. */
export function createDirtyTracker(getSnapshot, { onChange } = {}) {
  let baseline = JSON.stringify(getSnapshot());
  return {
    markClean() {
      baseline = JSON.stringify(getSnapshot());
      onChange?.(false);
    },
    snapshotNow() {
      baseline = JSON.stringify(getSnapshot());
    },
    isDirty() {
      return JSON.stringify(getSnapshot()) !== baseline;
    },
  };
}

/** Guard an in-page editor route: confirm before leaving when dirty. */
export function confirmDiscard(dirty) {
  if (!dirty) return true;
  return window.confirm('有未保存的更改，确定要离开吗？更改将丢失。');
}

export { imageAlt };
