// Entry point: theme, sidebar, routing, token dialog, global search, view mounting.

import {
  $, $$, icon, api, toast, openModal, tokenStore, parseHash, navigate, refreshUploadState,
  updateUploadStatusUi, confirmDialog, refreshImgBedStatus, imgBedState, bindImgBedControls,
} from './core.js';
import { renderMarkdown } from './markdown.js';
import { setSiteOrigin } from './assets.js';
import * as dashboard from './views/dashboard.js';
import * as articles from './views/articles.js';
import * as editor from './views/editor.js';
import * as notes from './views/notes.js';
import * as projects from './views/projects.js';
import * as about from './views/about.js';
import * as people from './views/people.js';
import * as taxonomy from './views/taxonomy.js';
import * as siteConfig from './views/site-config.js';
import * as lintBackups from './views/lint-backups.js';

const router = {
  dashboard: dashboard.mount,
  articles: articles.mount,
  editor: editor.mount,
  notes: notes.mount,
  projects: projects.mount,
  about: about.mount,
  friends: people.mountFriends,
  sponsors: people.mountSponsors,
  categories: taxonomy.mountCategories,
  tags: taxonomy.mountTags,
  'site-config': siteConfig.mount,
  lint: lintBackups.mountLint,
  backups: lintBackups.mountBackups,
};

const NAV_ALIAS = {
  editor: 'articles',
  'site-config': 'site-config',
};

const app = {
  currentView: null,
  cleanup: null,
  meta: { categories: [], tags: [] },
  tokenRequired: false,
};

// ---------------------------------------------------------------------------
// Icons injection
// ---------------------------------------------------------------------------

function hydrateIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach((el) => {
    if (el.dataset.iconReady) return;
    el.innerHTML = icon(el.dataset.icon, Number(el.dataset.iconSize) || 18);
    el.dataset.iconReady = '1';
  });
}

// ---------------------------------------------------------------------------
// Theme
// ---------------------------------------------------------------------------

function applyTheme(theme) {
  try {
    localStorage.setItem('admin:theme', theme);
  } catch {
    /* ignore */
  }
  document.documentElement.dataset.theme = theme === 'dark' ? 'dark' : 'light';
}

function initTheme() {
  $('#theme-toggle')?.addEventListener('click', () => {
    const current = document.documentElement.dataset.theme;
    applyTheme(current === 'dark' ? 'light' : 'dark');
  });
}

// ---------------------------------------------------------------------------
// Sidebar (mobile) + breadcrumb
// ---------------------------------------------------------------------------

function setSidebarOpen(open) {
  document.body.classList.toggle('sidebar-open', open);
  $('#sidebar-backdrop').hidden = !open;
}

function initSidebar() {
  $('#sidebar-toggle')?.addEventListener('click', () => setSidebarOpen(!document.body.classList.contains('sidebar-open')));
  $('#sidebar-backdrop')?.addEventListener('click', () => setSidebarOpen(false));
  $('#sidebar-nav')?.addEventListener('click', (event) => {
    const item = event.target.closest('.nav-item');
    if (!item) return;
    setSidebarOpen(false);
    navigate(item.dataset.view);
  });
  document.addEventListener('click', (event) => {
    const action = event.target.closest('[data-action="new-article"]');
    if (action && !event.target.closest('.article-row')) {
      navigate('editor', { new: '1' });
    }
  });
}

function setBreadcrumb(trail) {
  const el = $('#breadcrumb');
  if (!el) return;
  el.innerHTML = trail
    .map((item, index) => {
      const last = index === trail.length - 1;
      const label = item.label.length > 48 ? `${item.label.slice(0, 46)}…` : item.label;
      if (last) return `<b>${escapeText(label)}</b>`;
      return `<button type="button" class="crumb-link" data-crumb-view="${escapeAttr(item.view || '')}" style="border:0;background:transparent;padding:0;color:inherit;font:inherit;cursor:pointer;">${escapeText(label)}</button><span>/</span>`;
    })
    .join('');
  el.querySelectorAll('[data-crumb-view]').forEach((btn) => {
    btn.addEventListener('click', () => btn.dataset.crumbView && navigate(btn.dataset.crumbView));
  });
}

function escapeText(value) {
  return String(value ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
}
function escapeAttr(value) {
  return escapeText(value).replace(/"/g, '&quot;');
}

function setActiveNav(view) {
  const active = NAV_ALIAS[view] || view;
  $$('.nav-item').forEach((item) => item.classList.toggle('active', item.dataset.view === active));
}

// ---------------------------------------------------------------------------
// Token dialog
// ---------------------------------------------------------------------------

async function openTokenDialog() {
  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <p style="margin:0;color:var(--text-2);font-size:13.5px;">后端设置了 <code>API_TOKEN</code> 时，管理页的每个请求都需要携带 Bearer Token。Token 只保存在当前浏览器的 localStorage 中。</p>
    <div class="field">
      <label class="field-label" for="token-input">API Token</label>
      <input class="input" type="password" id="token-input" placeholder="粘贴 API_TOKEN" autocomplete="off">
      <span class="field-hint" id="token-status"></span>
    </div>`;
  const input = wrap.querySelector('#token-input');
  const status = wrap.querySelector('#token-status');
  const checkRow = document.createElement('div');
  checkRow.className = 'field';
  checkRow.innerHTML = `<label class="field-label" for="token-input">当前状态</label><span class="field-hint">${tokenStore.get() ? '已保存 Token' : '尚未设置 Token'}</span>`;
  wrap.appendChild(checkRow);
  const result = await openModal({
    title: 'API 访问令牌',
    wide: false,
    content: wrap,
    wide: false,
    confirmText: '保存并测试',
    cancelText: '关闭',
    onConfirm() {
      return { ok: true };
    },
  });
  const value = input.value.trim();
  if (value) {
    tokenStore.set(value);
    updateTokenStatus();
    toast('Token 已保存，正在验证…', { type: 'info' });
    try {
      await api.get('/meta');
      toast('Token 有效，已连接后端', { type: 'success' });
      routerRefresh();
    } catch (error) {
      if (error.status === 401) toast('Token 无效，请检查后重试', { type: 'error', duration: 5000 });
      else toast(error.message, { type: 'warning' });
    }
  } else {
    if (tokenStore.get()) {
      tokenStore.set('');
      updateTokenStatus();
      toast('已清除本地 Token', { type: 'info' });
    }
  }
  void result;
  // Keep input visible in dialog for UX before closing? openModal already closed; that's fine for saved flow.
  void status;
}

function updateTokenStatus() {
  const text = $('#token-status-text');
  if (!text) return;
  text.textContent = tokenStore.get() ? 'Token 已设置' : 'API Token';
}

// ---------------------------------------------------------------------------
// Global search: quick jump to matching articles / notes
// ---------------------------------------------------------------------------

function initGlobalSearch() {
  const input = $('#global-search');
  if (!input) return;

  const openResults = async (query) => {
    const trimmed = query.trim();
    if (!trimmed) return;
    const wrap = document.createElement('div');
    wrap.innerHTML = '<div class="field-hint">正在搜索…</div>';
    const modalPromise = openModal({
      title: `搜索「${trimmed}」`,
      content: wrap,
      wide: true,
      hideCancel: true,
      confirmText: '关闭',
      footer: true,
    });
    try {
      const [articleRes, noteRes] = await Promise.all([
        api.get(`/articles?search=${encodeURIComponent(trimmed)}&limit=8`),
        api.get(`/notes?search=${encodeURIComponent(trimmed)}`),
      ]);
      const articlesList = articleRes.data || [];
      const notesList = (noteRes || []).slice(0, 5);
      if (!articlesList.length && !notesList.length) {
        wrap.innerHTML = `<div class="empty-state" style="padding:20px;"><div class="empty-title">没有找到「${escapeText(trimmed)}」</div><div>试试其他关键词，或者按标题、描述、标签搜索。</div></div>`;
      } else {
        wrap.innerHTML = `
          ${articlesList.length ? `<div><div class="meta-section-title" style="margin-bottom:6px;">文章（${articleRes.total}）</div>
            <div class="dash-list">${articlesList.map((a) => `
              <div class="dash-row">
                <div class="dash-main">
                  <button type="button" class="dash-title" data-open-article="${escapeAttr(a.path)}" style="border:0;background:transparent;padding:0;text-align:left;color:inherit;width:100%;">${escapeText(a.title)}</button>
                  <div class="dash-meta"><span>${escapeText(a.path)}</span></div>
                </div>
                ${a.draft ? '<span class="badge badge-warning">草稿</span>' : ''}
              </div>`).join('')}</div></div>` : ''}
          ${notesList.length ? `<div><div class="meta-section-title" style="margin-bottom:6px;">碎碎念（${notesList.length}）</div>
            <div class="dash-list">${notesList.map((n) => `
              <div class="dash-row">
                <div class="dash-main">
                  <div class="dash-title">${escapeText(n.title || n.excerpt || n.path)}</div>
                  <div class="dash-meta"><span>${escapeText(n.path)}</span></div>
                </div>
              </div>`).join('')}</div></div>` : ''}`;
      }
    } catch (error) {
      wrap.innerHTML = `<div class="empty-state" style="padding:20px;"><div class="empty-title">搜索失败</div><div>${escapeText(error.message)}</div></div>`;
    }
    return modalPromise;
  };

  const modalRoot = document.getElementById('modal-root');
  document.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-open-article]');
    if (btn) {
      const path = btn.dataset.openArticle;
      document.querySelector('.modal-overlay')?.remove();
      navigate('editor', { path });
    }
    void modalRoot;
  });

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && input.value.trim()) {
      event.preventDefault();
      openResults(input.value);
    }
  });
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

let routeToken = 0;

async function handleRoute() {
  const token = ++routeToken;
  const { view, params } = parseHash();
  const route = router[view] || router.dashboard;

  // Cleanup previous view (editor key handlers etc.)
  if (app.cleanup) {
    try {
      app.cleanup();
    } catch {
      /* ignore */
    }
    app.cleanup = null;
  }

  setActiveNav(view);
  const root = $('#view-root');
  const ctx = {
    setBreadcrumb,
    meta: app.meta,
    refreshMeta: refreshMetaData,
    pendingNewTitle: app.pendingNewTitle,
    pendingNewCategory: app.pendingNewCategory,
  };
  app.pendingNewTitle = '';
  app.pendingNewCategory = '';
  root.innerHTML = '';
  root.scrollTop = 0;
  window.scrollTo({ top: 0 });

  try {
    const result = await route(root, ctx, params);
    if (token !== routeToken) {
      // Navigation happened while the view was loading: clean up what we got.
      result?.cleanup?.();
      return;
    }
    app.cleanup = result?.cleanup || null;
    app.currentView = view;
  } catch (error) {
    if (token !== routeToken) return;
    root.innerHTML = `<div class="card error-state"><div class="empty-icon">${icon('alert', 22)}</div><div class="empty-title">页面加载失败</div><div>${escapeText(error.message)}</div><button type="button" class="btn btn-sm" onclick="location.reload()">刷新重试</button></div>`;
  }
}

function routerRefresh() {
  const { view, params } = parseHash();
  // Re-run the current view.
  handleRoute().then(() => {
    void view;
    void params;
  });
}

async function refreshMetaData() {
  try {
    const [categories, tags, meta] = await Promise.all([
      api.get('/categories'),
      api.get('/tags'),
      api.get('/meta').catch(() => null),
    ]);
    app.meta = { categories: categories || [], tags: tags || [] };
    if (meta?.siteUrl) setSiteOrigin(meta.siteUrl);
  } catch {
    /* best effort */
  }
}

async function refreshArticleCount() {
  try {
    const data = await api.get('/articles?limit=1');
    const el = document.getElementById('nav-article-count');
    if (el) {
      el.textContent = String(data.total ?? '');
      el.hidden = !data.total;
    }
  } catch {
    /* ignore */
  }
}

async function refreshLintBadge() {
  try {
    const report = await api.get('/lint');
    const el = document.getElementById('lint-count');
    if (el) {
      el.textContent = String(report.total);
      el.hidden = report.total === 0;
      el.classList.toggle('is-warn', report.counts.error + report.counts.warn > 0);
    }
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

async function init() {
  hydrateIcons();
  // Broken remote images (logos/avatars) fall back to their inline icon.
  document.addEventListener('error', (event) => {
    const img = event.target;
    if (!(img instanceof HTMLImageElement)) return;
    if (img.dataset.fallbackIcon) {
      const span = document.createElement('span');
      span.className = img.className;
      span.style.cssText = 'display:grid;place-items:center;color:var(--text-3)';
      span.innerHTML = icon(img.dataset.fallbackIcon, 18);
      img.replaceWith(span);
    } else if (img.dataset.fallbackInitial) {
      img.parentElement.textContent = img.dataset.fallbackInitial;
    }
  }, true);
  initTheme();
  initSidebar();
  bindImgBedControls(document);
  initGlobalSearch();
  updateTokenStatus();

  $('#token-btn')?.addEventListener('click', openTokenDialog);
  $('#upload-status-btn')?.addEventListener('click', () => {
    toast(uploadStateMessage(), { type: 'info', duration: 5000 });
  });
  $('#imgbed-status-btn')?.addEventListener('click', async () => {
    await refreshImgBedStatus();
    const status = imgBedState.status;
    toast(status?.running
      ? `img-bed-service 运行中：${status.url}${status.managed ? '（由后端自动启动）' : ''}`
      : `img-bed-service 未运行：${status?.message || '点开总览可启动'}`, { type: status?.running ? 'success' : 'info', duration: 4000 });
  });
  $('#refresh-btn')?.addEventListener('click', async () => {
    await Promise.all([refreshMetaData(), refreshArticleCount()]);
    handleRoute();
    toast('数据已刷新', { type: 'info', duration: 1500 });
  });

  // Keyboard shortcut: "/" focuses global search (unless typing in a field).
  document.addEventListener('keydown', (event) => {
    if (event.key === '/' && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')) {
      event.preventDefault();
      $('#global-search')?.focus();
    }
  });

  window.addEventListener('hashchange', () => handleRoute());
  window.addEventListener('admin:unauthorized', () => {
    app.tokenRequired = true;
    if (!app.tokenDialogOpen) {
      app.tokenDialogOpen = true;
      openTokenDialog().finally(() => {
        app.tokenDialogOpen = false;
      });
    }
  });

  // Pre-flight: if auth is required and we have no token yet, ask for it
  // right away instead of letting every view fail with 401.
  try {
    const health = await fetch('/api/health').then((r) => r.json());
    app.tokenRequired = Boolean(health?.authRequired);
    if (app.tokenRequired && !tokenStore.get()) {
      await openTokenDialog();
    }
  } catch {
    /* ignore */
  }
  await Promise.all([refreshUploadState(), refreshMetaData(), refreshImgBedStatus()]);
  updateUploadStatusUi();

  if (!location.hash) history.replaceState(null, '', '#/dashboard');
  await handleRoute();
  refreshArticleCount();
  refreshLintBadge();
}

function uploadStateMessage() {
  return document.getElementById('upload-status-text')?.textContent?.includes('已启用')
    ? '图片上传已启用：粘贴、拖拽或选择图片会通过后端代理上传到图床（Token 保存在服务端）。'
    : '图片上传未启用：请在后端设置 UPLOAD_ENDPOINT / UPLOAD_TOKEN 环境变量后重启。编辑器仍可填入图片 URL。';
}

init();
