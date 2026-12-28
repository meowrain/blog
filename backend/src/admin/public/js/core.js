// Shared runtime: DOM helpers, API client (with optional bearer token),
// toasts, dialogs, routing and the top-level state.

import { icon } from './icons.js';
import { escapeHtml } from './markdown.js';

export { icon, escapeHtml };

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

// ---------------------------------------------------------------------------
// Token (API_TOKEN support)
// ---------------------------------------------------------------------------

const TOKEN_KEY = 'admin:api-token';
export const tokenStore = {
  get() {
    try {
      return localStorage.getItem(TOKEN_KEY) || '';
    } catch {
      return '';
    }
  },
  set(value) {
    try {
      if (value) localStorage.setItem(TOKEN_KEY, value);
      else localStorage.removeItem(TOKEN_KEY);
    } catch {
      /* storage may be unavailable */
    }
  },
};

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

export function formatCategoryDisplay(category = '') {
  const value = Array.isArray(category) ? category.join(' / ') : category;
  return String(value || '')
    .replace(/[\\/]+/g, '/')
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)
    .join(' > ');
}

export function categoryList(category) {
  if (Array.isArray(category)) return category.map((c) => String(c).trim()).filter(Boolean);
  const value = String(category || '').trim();
  return value ? [value] : [];
}

export function normalizeCategoryPath(category = '') {
  const first = Array.isArray(category) ? category[0] : category;
  return String(first || '')
    .replace(/>/g, '/')
    .replace(/[\\/]+/g, '/')
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)
    .join('/');
}

export function parseTags(raw = '') {
  if (Array.isArray(raw)) return raw.map((t) => String(t).trim()).filter(Boolean);
  return String(raw)
    .split(/[,，]/)
    .map((t) => t.trim())
    .filter(Boolean);
}

export function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString('zh-CN');
}

export function formatDateTime(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('zh-CN');
}

export function relativeTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const diff = Date.now() - date.getTime();
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diff < minute) return '刚刚';
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
  if (diff < 30 * day) return `${Math.floor(diff / day)} 天前`;
  return formatDate(value);
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/** Convert an ISO/zone-less date string to the value of <input type="datetime-local">. */
export function toDateTimeLocal(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Convert a datetime-local value back to an ISO string (or null when empty). */
export function fromDateTimeLocal(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function toDateInput(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function debounce(fn, wait = 250) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

// ---------------------------------------------------------------------------
// API client
// ---------------------------------------------------------------------------

export const API_BASE = '/api';

export class ApiError extends Error {
  constructor(message, status, code, payload) {
    super(message);
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

export const api = {
  async request(endpoint, { method = 'GET', body, headers = {}, raw = false } = {}) {
    const finalHeaders = { ...headers };
    if (body !== undefined && !(body instanceof FormData)) {
      finalHeaders['Content-Type'] = 'application/json';
    }
    const token = tokenStore.get();
    if (token) {
      finalHeaders.Authorization = `Bearer ${token}`;
    }

    let response;
    try {
      response = await fetch(`${API_BASE}${endpoint}`, {
        method,
        headers: finalHeaders,
        body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
      });
    } catch {
      throw new ApiError('无法连接后端服务，请确认服务已启动', 0, 'NETWORK');
    }

    if (response.status === 401) {
      const payload = await response.json().catch(() => null);
      const error = new ApiError(
        token ? 'API Token 无效或已过期，请点击左下角重新设置' : '需要设置 API Token 才能访问（点击左下角「API Token」）',
        401,
        'UNAUTHORIZED',
        payload,
      );
      window.dispatchEvent(new CustomEvent('admin:unauthorized'));
      throw error;
    }

    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      const rawMessage = payload?.message || payload?.error || response.statusText || '请求失败';
      const message = Array.isArray(rawMessage) ? rawMessage.join('；') : rawMessage;
      throw new ApiError(message, response.status, payload?.code, payload);
    }

    if (response.status === 204) return null;
    if (raw) return response;
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  },

  get(endpoint) {
    return this.request(endpoint);
  },
  post(endpoint, body) {
    return this.request(endpoint, { method: 'POST', body });
  },
  patch(endpoint, body) {
    return this.request(endpoint, { method: 'PATCH', body });
  },
  put(endpoint, body) {
    return this.request(endpoint, { method: 'PUT', body });
  },
  delete(endpoint) {
    return this.request(endpoint, { method: 'DELETE' });
  },
  upload(endpoint, formData) {
    return this.request(endpoint, { method: 'POST', body: formData });
  },
};

// ---------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------

let toastRoot = null;

export function toast(message, options = {}) {
  const { type = 'info', duration = 3200, action = null } = options;
  toastRoot = toastRoot || document.getElementById('toast-root');
  if (!toastRoot) return;
  const key = `${type}:${message}`;
  for (const existing of toastRoot.querySelectorAll('.toast')) {
    if (existing.dataset.key === key) existing.remove();
  }

  const node = document.createElement('div');
  node.className = `toast ${type}`;
  node.dataset.key = key;
  node.setAttribute('role', 'status');
  const iconName = { success: 'check', error: 'alert', warning: 'alert', info: 'info' }[type] || 'info';
  node.innerHTML = `${icon(iconName, 16)}<span class="toast-text"></span>`;
  node.querySelector('.toast-text').textContent = message;

  let timer = null;
  const dismiss = () => {
    if (!node.isConnected) return;
    clearTimeout(timer);
    node.classList.add('leaving');
    setTimeout(() => node.remove(), 160);
  };

  if (action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'toast-action';
    button.textContent = action.label;
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      dismiss();
      action.onClick();
    });
    node.appendChild(button);
  }

  node.addEventListener('click', dismiss);
  toastRoot.appendChild(node);
  timer = setTimeout(dismiss, action ? Math.max(duration, 6000) : duration);
}

// ---------------------------------------------------------------------------
// Modal dialogs
// ---------------------------------------------------------------------------

let activeModal = null;
let previouslyFocused = null;

export function openModal(config) {
  return new Promise((resolve) => {
    const {
      title = '',
      content = '', // HTML string or Node
      confirmText = '确定',
      cancelText = '取消',
      danger = false,
      wide = false,
      hideCancel = false,
      footer = true,
      onMount = null,
      onConfirm = null,
      beforeClose = null,
    } = config;

    if (activeModal) activeModal.close({ ok: false });

    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
      <div class="modal${wide ? ' wide' : ''}" role="dialog" aria-modal="true">
        <div class="modal-head">
          <h2></h2>
          <button type="button" class="icon-btn" data-modal-close aria-label="关闭">${icon('x', 16)}</button>
        </div>
        <div class="modal-body"></div>
        ${footer ? `<div class="modal-foot">
          ${hideCancel ? '' : `<button type="button" class="btn" data-modal-cancel></button>`}
          <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-modal-confirm></button>
        </div>` : ''}
      </div>`;

    overlay.querySelector('h2').textContent = title;
    const body = overlay.querySelector('.modal-body');
    if (content instanceof Node) body.appendChild(content);
    else body.innerHTML = content;
    if (!hideCancel) overlay.querySelector('[data-modal-cancel]').textContent = cancelText;
    const confirmBtn = overlay.querySelector('[data-modal-confirm]');
    if (confirmBtn) confirmBtn.textContent = confirmText;

    const focusables = () =>
      $$('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])', overlay).filter(
        (el) => !el.disabled && el.offsetParent !== null,
      );

    let closed = false;
    const close = (result) => {
      if (closed) return;
      closed = true;
      overlay.remove();
      document.removeEventListener('keydown', onKeydown, true);
      activeModal = null;
      if (previouslyFocused?.focus) {
        try {
          previouslyFocused.focus();
        } catch {
          /* ignore */
        }
      }
      resolve(result);
    };

    const attemptConfirm = async () => {
      if (!confirmBtn) return close({ ok: true, element: body });
      const result = onConfirm ? await onConfirm(body, close) : { ok: true, element: body };
      if (result && result.ok === false) return;
      if (result && result.keepOpen) return;
      close(result && 'values' in result ? result : { ok: true, element: body, ...(result || {}) });
    };

    const attemptClose = async (result) => {
      if (beforeClose) {
        const allowed = await beforeClose(result);
        if (allowed === false) return;
      }
      close(result || { ok: false, element: body });
    };

    function onKeydown(event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        attemptClose({ ok: false, element: body });
        return;
      }
      if (event.key === 'Tab') {
        const items = focusables();
        if (items.length === 0) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && confirmBtn) {
        event.preventDefault();
        confirmBtn.click();
      }
    }

    confirmBtn?.addEventListener('click', attemptConfirm);
    overlay.querySelector('[data-modal-cancel]')?.addEventListener('click', () => attemptClose({ ok: false, element: body }));
    overlay.querySelector('[data-modal-close]')?.addEventListener('click', () => attemptClose({ ok: false, element: body }));
    overlay.addEventListener('mousedown', (event) => {
      if (event.target === overlay) attemptClose({ ok: false, element: body });
    });
    document.addEventListener('keydown', onKeydown, true);

    previouslyFocused = document.activeElement;
    document.body.appendChild(overlay);
    activeModal = { close: (result) => attemptClose(result) };

    if (onMount) onMount(body, close);
    const first = body.querySelector('input:not([type=hidden]), select, textarea, button');
    (first || confirmBtn || overlay.querySelector('[data-modal-close]'))?.focus();
  });
}

/** Simple confirm dialog. Resolves boolean. */
export async function confirmDialog({ title, message, confirmText = '确定', cancelText = '取消', danger = false, note = '' }) {
  const { ok } = await openModal({
    title,
    content: `<p>${escapeHtml(message)}</p>${note ? `<div class="dialog-note">${escapeHtml(note)}</div>` : ''}`,
    confirmText,
    cancelText,
    danger,
  });
  return ok;
}

/** Text prompt dialog. Resolves trimmed string or null. */
export async function promptDialog({ title, label = '', value = '', placeholder = '', hint = '', required = true, confirmText = '确定', datalistId = '' }) {
  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <div class="field">
      ${label ? `<label class="field-label" for="prompt-input">${escapeHtml(label)}</label>` : ''}
      <input class="input" id="prompt-input" type="text" autocomplete="off" ${datalistId ? `list="${escapeHtml(datalistId)}"` : ''}>
      ${hint ? `<span class="field-hint">${escapeHtml(hint)}</span>` : ''}
      <span class="dialog-error" hidden></span>
    </div>`;
  const input = wrap.querySelector('input');
  input.value = value;
  input.placeholder = placeholder;
  const error = wrap.querySelector('.dialog-error');

  const result = await openModal({
    title,
    content: wrap,
    confirmText,
    onConfirm(body) {
      const raw = input.value.trim();
      if (required && !raw) {
        error.textContent = '此项为必填';
        error.hidden = false;
        input.focus();
        return { ok: false };
      }
      return { ok: true, value: raw };
    },
  });
  return result.ok ? String(result.value ?? '').trim() : null;
}

/** Select one option from a list. Resolves chosen value or null. */
export async function selectDialog({ title, label = '', options = [], value, confirmText = '确定' }) {
  const wrap = document.createElement('div');
  wrap.className = 'field';
  wrap.innerHTML = `${label ? `<label class="field-label">${escapeHtml(label)}</label>` : ''}<select class="select"></select>`;
  const select = wrap.querySelector('select');
  for (const option of options) {
    const el = document.createElement('option');
    el.value = option.value;
    el.textContent = option.label;
    select.appendChild(el);
  }
  if (value !== undefined) select.value = value;
  const result = await openModal({
    title,
    content: wrap,
    confirmText,
    onConfirm() {
      return { ok: true, value: select.value };
    },
  });
  return result.ok ? select.value : null;
}

// ---------------------------------------------------------------------------
// Client-side hash routing
// ---------------------------------------------------------------------------

export const VIEWS = [
  'dashboard', 'articles', 'editor', 'notes', 'note-editor', 'projects', 'project-editor',
  'about', 'friends', 'sponsors', 'categories', 'tags', 'site-config', 'lint', 'backups',
];

export function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  if (!raw) return { view: 'dashboard', params: new URLSearchParams() };
  const [view, query = ''] = raw.split('?');
  return {
    view: VIEWS.includes(view) ? view : 'dashboard',
    params: new URLSearchParams(query),
  };
}

export function buildHash(view, params = {}) {
  const search = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '' || value === false) return;
    search.set(key, String(value));
  });
  const query = search.toString();
  return `#/${view}${query ? `?${query}` : ''}`;
}

export function navigate(view, params = {}, { replace = false } = {}) {
  const next = buildHash(view, params);
  if (location.hash === next) {
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    return;
  }
  if (replace) history.replaceState(null, '', next);
  else location.hash = next;
  if (replace) window.dispatchEvent(new HashChangeEvent('hashchange'));
}


// ---------------------------------------------------------------------------
// img-bed-service lifecycle / status (managed by backend)
// ---------------------------------------------------------------------------

export const imgBedState = {
  status: null,
  loaded: false,
  busy: '',
  lastMessage: '',
  lastOk: true,
};

export async function refreshImgBedStatus() {
  try {
    imgBedState.status = await api.get('/imgbed/status');
  } catch (error) {
    imgBedState.status = {
      running: false,
      reachable: false,
      managed: false,
      url: '',
      message: error?.message || '无法查询图床服务状态',
    };
  }
  imgBedState.loaded = true;
  updateImgBedStatusUi();
  return imgBedState;
}

function setText(el, value) {
  if (el) el.textContent = value;
}

export function updateImgBedStatusUi() {
  const dot = document.getElementById('imgbed-status-dot');
  const text = document.getElementById('imgbed-status-text');
  const status = imgBedState.status;
  if (dot) dot.className = `dot ${status?.running ? 'ok' : 'off'}`;
  if (text) {
    if (!imgBedState.loaded) setText(text, '图床：检测中…');
    else if (status?.running) setText(text, 'img-bed：运行中');
    else setText(text, 'img-bed：未运行');
  }
  document.querySelectorAll('[data-imgbed-status]').forEach((el) => {
    renderImgBedCard(el);
  });
}

export function renderImgBedCard(root) {
  if (!root) return;
  const status = imgBedState.status;
  const running = Boolean(status?.running);
  const uploadReady = Boolean(uploadState.enabled);
  const busy = imgBedState.busy;
  root.innerHTML = `
    <div class="imgbed-card">
      <div class="imgbed-main">
        <span class="dot ${running ? 'ok' : 'off'}"></span>
        <div style="min-width:0">
          <h2 class="card-title">图床服务 img-bed-service <span class="badge ${running ? 'badge-success' : 'badge-warning'}" style="margin-left:6px">${running ? '运行中' : '未运行'}</span></h2>
          <p class="card-desc" style="margin:4px 0 0">${escapeHtml(status?.message || '正在检测…')}</p>
          <div class="imgbed-meta">
            <span>地址 <code>${escapeHtml(status?.url || '—')}</code></span>
            <span>管理 <code>${running ? (status?.managed ? '由后端自动启动' : '外部进程') : '—'}</code></span>
            ${status?.repo ? `<span>仓库 <code>${escapeHtml(status.repo)}</code></span>` : ''}
            ${status?.branch ? `<span>分支 <code>${escapeHtml(status.branch)}</code></span>` : ''}
            <span>上传代理 <span class="dot ${uploadReady ? 'ok' : 'off'}" style="display:inline-block;vertical-align:middle;margin-right:4px"></span>${uploadReady ? '已配置' : '未配置'}</span>
            <span>检测于 ${escapeHtml(status?.checkedAt ? new Date(status.checkedAt).toLocaleTimeString() : '—')}</span>
          </div>
          ${imgBedState.lastMessage ? `<div class="imgbed-log">${escapeHtml(imgBedState.lastMessage)}</div>` : ''}
        </div>
      </div>
      <div class="imgbed-actions">
        <button type="button" class="btn btn-sm" data-imgbed-refresh ${busy ? 'disabled' : ''}>${busy === 'refresh' ? '刷新中…' : '刷新状态'}</button>
        ${running
          ? `<button type="button" class="btn btn-sm" data-imgbed-action="restart" ${busy ? 'disabled' : ''}>${busy === 'restart' ? '重启中…' : '重启'}</button>
             <button type="button" class="btn btn-sm" data-imgbed-action="stop" ${busy ? 'disabled' : ''}>${busy === 'stop' ? '停止中…' : '停止'}</button>`
          : `<button type="button" class="btn btn-primary btn-sm" data-imgbed-action="start" ${busy ? 'disabled' : ''}>${busy === 'start' ? '启动中…' : '启动服务'}</button>`}
      </div>
    </div>`;
}

export async function runImgBedAction(action) {
  if (!['start', 'stop', 'restart'].includes(action)) return;
  if (imgBedState.busy) return;
  imgBedState.busy = action;
  imgBedState.lastMessage = '';
  updateImgBedStatusUi();
  try {
    const result = await api.post(`/imgbed/${action}`, { action });
    imgBedState.lastOk = Boolean(result?.ok);
    imgBedState.lastMessage = `${result?.message || (result?.ok ? '完成' : '失败')}${result?.output ? `\n${result.output}` : ''}`;
    if (result?.status) imgBedState.status = result.status;
    toast(result?.ok ? (result.message || '图床服务操作成功') : (result?.message || '图床服务操作失败'), {
      type: result?.ok ? 'success' : 'error',
      duration: result?.ok ? 2500 : 5000,
    });
  } catch (error) {
    imgBedState.lastOk = false;
    imgBedState.lastMessage = error?.message || '请求失败';
    toast(`图床服务操作失败：${error?.message || '请求失败'}`, { type: 'error', duration: 5000 });
  } finally {
    imgBedState.busy = '';
    imgBedState.loaded = true;
    await refreshImgBedStatus();
    await refreshUploadState();
  }
}

/** 事件委托：监控卡片与侧栏入口共用 */
export function bindImgBedControls(root = document) {
  root.addEventListener('click', (event) => {
    const refresh = event.target.closest('[data-imgbed-refresh]');
    if (refresh) {
      event.preventDefault();
      void refreshImgBedStatus();
      return;
    }
    const action = event.target.closest('[data-imgbed-action]');
    if (action) {
      event.preventDefault();
      void runImgBedAction(action.dataset.imgbedAction);
    }
  });
}

// ---------------------------------------------------------------------------
// Image upload proxy client (endpoint configured server-side)
// ---------------------------------------------------------------------------

export const uploadState = {
  enabled: false,
  maxBytes: 10 * 1024 * 1024,
  checked: false,
};

export async function refreshUploadState() {
  try {
    const config = await api.get('/uploads/config');
    uploadState.enabled = Boolean(config?.enabled);
    uploadState.maxBytes = config?.maxBytes || uploadState.maxBytes;
  } catch {
    uploadState.enabled = false;
  }
  uploadState.checked = true;
  updateUploadStatusUi();
  return uploadState;
}

export function updateUploadStatusUi() {
  const dot = document.getElementById('upload-status-dot');
  const text = document.getElementById('upload-status-text');
  if (!dot || !text) return;
  dot.className = `dot ${uploadState.enabled ? 'ok' : 'off'}`;
  text.textContent = uploadState.enabled ? '图片上传：已启用' : '图片上传：未配置';
}

export async function uploadImageFile(file) {
  if (!uploadState.enabled) {
    throw new Error('服务端未配置图片上传（UPLOAD_ENDPOINT），请联系管理员或直接粘贴图片 URL');
  }
  if (!file || !file.type.startsWith('image/')) {
    throw new Error('只能上传图片文件');
  }
  if (file.size > uploadState.maxBytes) {
    throw new Error(`图片超过 ${formatBytes(uploadState.maxBytes)}`);
  }
  const form = new FormData();
  form.append('image', file, file.name || 'pasted-image.png');
  const data = await api.upload('/uploads/image', form);
  if (!data?.url) throw new Error('图床未返回图片地址');
  return data;
}

export function imageAlt(name = '') {
  return (name.replace(/\.[^.]+$/, '').trim() || '图片').replace(/[[\]()]/g, '');
}

/** Render an <img> with a graceful fallback (avatar / logo / cover). */
export function imageWithFallback(src, alt, className, fallbackIcon = 'image', fallbackHtml = '') {
  if (!src) return fallbackHtml;
  return `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt || '')}" class="${className}" loading="lazy" onerror="this.onerror=null;this.replaceWith(Object.assign(document.createElement('span'),{className:'${className} fallback',innerHTML:'${fallbackIcon ? icon(fallbackIcon, 18) : ''}'}))">`;
}
