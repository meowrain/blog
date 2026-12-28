// 友链 (friends) and 赞助 (sponsors): JSON entry lists rendered as cards.

import {
  api, icon, escapeHtml, toast, openModal, confirmDialog, formatDate,
} from '../core.js';
import { resolveAssetUrl } from '../assets.js';

function avatarHtml(src, name) {
  if (src) {
    return `<span class="person-avatar"><img src="${escapeHtml(resolveAssetUrl(src))}" alt="" loading="lazy" data-fallback-initial="${escapeHtml((name || '?').slice(0, 1))}"></span>`;
  }
  return `<span class="person-avatar">${escapeHtml((name || '?').slice(0, 1))}</span>`;
}

export async function mountFriends(root, ctx, params) {
  ctx.setBreadcrumb([{ label: '友链' }]);
  const state = { search: params.get('search') || '', items: [] };

  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">友链</h1>
        <p class="page-sub" id="friends-summary">src/data/friends/*.json · 渲染到 /friends/</p>
      </div>
      <div class="head-actions">
        <button type="button" class="btn btn-primary btn-sm" data-action="new">${icon('plus', 14)}<span>添加友链</span></button>
      </div>
    </div>
    <div class="toolbar" style="margin-bottom:16px;">
      <div class="search-box grow">
        <span>${icon('search', 15)}</span>
        <input class="input" type="search" id="friend-search" placeholder="搜索名称、描述、链接…" autocomplete="off">
      </div>
    </div>
    <div id="friends-list"></div>
  `;
  const listEl = root.querySelector('#friends-list');
  const searchEl = root.querySelector('#friend-search');
  searchEl.value = state.search;

  const render = () => {
    if (!state.items.length) {
      listEl.innerHTML = `<div class="card empty-state"><div class="empty-icon">${icon('friends', 22)}</div><div class="empty-title">${state.search ? '没有匹配的友链' : '还没有友链'}</div><button type="button" class="btn btn-primary btn-sm" data-action="${state.search ? 'clear' : 'new'}">${state.search ? '清除搜索' : '添加友链'}</button></div>`;
      return;
    }
    listEl.innerHTML = `<div class="grid-cards">${state.items.map((item) => `
      <article class="card person-card" data-id="${escapeHtml(item.id)}">
        ${avatarHtml(item.data.avatar, item.data.name)}
        <div class="person-main">
          <div class="person-name">${escapeHtml(item.data.name || item.id)}</div>
          <div class="person-sub" title="${escapeHtml(item.data.description)}">${escapeHtml(item.data.description || item.data.url || '')}</div>
          ${item.data.url ? `<a class="person-sub" href="${escapeHtml(item.data.url)}" target="_blank" rel="noopener" style="display:inline-block;text-decoration:none;">${icon('external', 11)} ${escapeHtml(item.data.url)}</a>` : ''}
        </div>
        <div class="person-actions">
          <button type="button" class="btn btn-xs btn-ghost btn-icon" data-action="edit" title="编辑">${icon('edit', 14)}</button>
          <button type="button" class="btn btn-xs btn-ghost btn-icon" data-action="delete" title="删除">${icon('trash', 14)}</button>
        </div>
      </article>`).join('')}</div>`;
  };

  const load = async () => {
    listEl.innerHTML = `<div class="grid-cards">${Array.from({ length: 6 }, () => `<div class="card person-card"><span class="skeleton person-avatar"></span><div class="person-main"><div class="skeleton sk-line" style="width:50%"></div><div class="skeleton sk-line" style="width:80%;margin:0"></div></div></div>`).join('')}</div>`;
    try {
      state.items = await api.get(`/friends${state.search ? `?search=${encodeURIComponent(state.search)}` : ''}`);
      root.querySelector('#friends-summary').textContent = `共 ${state.items.length} 个友链 · src/data/friends/*.json`;
      render();
    } catch (error) {
      listEl.innerHTML = `<div class="card error-state"><div class="empty-icon">${icon('alert', 22)}</div><div class="empty-title">加载失败</div><div>${escapeHtml(error.message)}</div><button type="button" class="btn btn-sm" data-action="retry">重试</button></div>`;
    }
  };

  const openEditor = (item = null) => {
    const data = item?.data || { name: '', avatar: '', description: '', url: '' };
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <div class="field-row">
        <div class="field">
          <label class="field-label" for="fr-id">文件名 / 条目 ID（不含 .json）</label>
          <input class="input" type="text" id="fr-id" placeholder="留空使用名称" ${item ? 'disabled' : ''}>
        </div>
        <div class="field">
          <label class="field-label" for="fr-name">名称</label>
          <input class="input" type="text" id="fr-name">
        </div>
      </div>
      <div class="field">
        <label class="field-label" for="fr-url">站点链接</label>
        <input class="input" type="text" id="fr-url" placeholder="https://">
      </div>
      <div class="field">
        <label class="field-label" for="fr-avatar">头像 URL（可留空）</label>
        <input class="input" type="text" id="fr-avatar" placeholder="https://… 或 /favicon/…">
      </div>
      <div class="field">
        <label class="field-label" for="fr-desc">描述</label>
        <textarea class="textarea" id="fr-desc" rows="3"></textarea>
      </div>
    `;
    wrap.querySelector('#fr-id').value = item?.id || '';
    wrap.querySelector('#fr-name').value = data.name || '';
    wrap.querySelector('#fr-url').value = data.url || '';
    wrap.querySelector('#fr-avatar').value = data.avatar || '';
    wrap.querySelector('#fr-desc').value = data.description || '';

    const result = openModal({
      title: item ? `编辑友链 · ${item.id}` : '添加友链',
      content: wrap,
      confirmText: item ? '保存' : '创建',
      onConfirm() {
        const name = wrap.querySelector('#fr-name').value.trim();
        const url = wrap.querySelector('#fr-url').value.trim();
        if (!name) {
          toast('请填写名称', { type: 'warning' });
          return { ok: false };
        }
        if (!url) {
          toast('请填写站点链接', { type: 'warning' });
          return { ok: false };
        }
        const payload = {
          name,
          url,
          avatar: wrap.querySelector('#fr-avatar').value.trim(),
          description: wrap.querySelector('#fr-desc').value.trim(),
        };
        if (!item) {
          const id = wrap.querySelector('#fr-id').value.trim();
          if (id) payload.id = id;
        }
        return { ok: true, payload };
      },
    });
    return result.then(async ({ ok, payload }) => {
      if (!ok) return;
      try {
        if (item) await api.patch(`/friends/${encodeURIComponent(item.id)}`, payload);
        else await api.post('/friends', payload);
        toast(item ? '友链已保存' : '友链已添加', { type: 'success' });
        await load();
      } catch (error) {
        toast(`保存失败：${error.message}`, { type: 'error', duration: 5000 });
      }
    });
  };

  root.addEventListener('click', async (event) => {
    const actionEl = event.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;
    if (action === 'new') return openEditor();
    if (action === 'retry' || action === 'clear') {
      if (action === 'clear') {
        state.search = '';
        searchEl.value = '';
      }
      return load();
    }
    const card = event.target.closest('.person-card');
    const item = state.items.find((f) => f.id === card?.dataset.id);
    if (!item) return;
    if (action === 'edit') openEditor(item);
    if (action === 'delete') {
      const ok = await confirmDialog({
        title: '删除友链',
        message: `确认删除友链「${item.data.name || item.id}」？`,
        note: `${item.id}.json`,
        confirmText: '删除',
        danger: true,
      });
      if (!ok) return;
      try {
        const result = await api.delete(`/friends/${encodeURIComponent(item.id)}`);
        await load();
        toast('友链已删除', {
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
      } catch (error) {
        toast(`删除失败：${error.message}`, { type: 'error', duration: 4500 });
      }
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

  await load();
  return {};
}

export async function mountSponsors(root, ctx, params) {
  ctx.setBreadcrumb([{ label: '赞助' }]);
  const state = { search: params.get('search') || '', items: [] };

  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">赞助</h1>
        <p class="page-sub" id="sponsors-summary">src/data/sponsors/*.json · 渲染到 /sponsors/</p>
      </div>
      <div class="head-actions">
        <button type="button" class="btn btn-primary btn-sm" data-action="new">${icon('plus', 14)}<span>添加赞助者</span></button>
      </div>
    </div>
    <div class="toolbar" style="margin-bottom:16px;">
      <div class="search-box grow">
        <span>${icon('search', 15)}</span>
        <input class="input" type="search" id="sponsor-search" placeholder="搜索名称、金额、日期…" autocomplete="off">
      </div>
    </div>
    <div id="sponsors-list"></div>
  `;
  const listEl = root.querySelector('#sponsors-list');
  const searchEl = root.querySelector('#sponsor-search');
  searchEl.value = state.search;

  const render = () => {
    if (!state.items.length) {
      listEl.innerHTML = `<div class="card empty-state"><div class="empty-icon">${icon('sponsors', 22)}</div><div class="empty-title">${state.search ? '没有匹配的赞助者' : '还没有赞助记录'}</div><button type="button" class="btn btn-primary btn-sm" data-action="${state.search ? 'clear' : 'new'}">${state.search ? '清除搜索' : '添加赞助者'}</button></div>`;
      return;
    }
    listEl.innerHTML = `<div class="grid-cards">${state.items.map((item) => `
      <article class="card person-card" data-id="${escapeHtml(item.id)}">
        ${avatarHtml(item.data.avatar, item.data.name)}
        <div class="person-main">
          <div class="person-name">${escapeHtml(item.data.name || item.id)}</div>
          <div class="person-sub">${escapeHtml(item.data.amount || '—')} · ${escapeHtml(item.data.date || '—')}</div>
        </div>
        <span class="badge badge-primary">${escapeHtml(item.data.amount || '赞助')}</span>
        <div class="person-actions">
          <button type="button" class="btn btn-xs btn-ghost btn-icon" data-action="edit" title="编辑">${icon('edit', 14)}</button>
          <button type="button" class="btn btn-xs btn-ghost btn-icon" data-action="delete" title="删除">${icon('trash', 14)}</button>
        </div>
      </article>`).join('')}</div>`;
  };

  const load = async () => {
    listEl.innerHTML = `<div class="grid-cards">${Array.from({ length: 6 }, () => `<div class="card person-card"><span class="skeleton person-avatar"></span><div class="person-main"><div class="skeleton sk-line" style="width:50%"></div><div class="skeleton sk-line" style="width:80%;margin:0"></div></div></div>`).join('')}</div>`;
    try {
      state.items = await api.get(`/sponsors${state.search ? `?search=${encodeURIComponent(state.search)}` : ''}`);
      root.querySelector('#sponsors-summary').textContent = `共 ${state.items.length} 位赞助者 · src/data/sponsors/*.json`;
      render();
    } catch (error) {
      listEl.innerHTML = `<div class="card error-state"><div class="empty-icon">${icon('alert', 22)}</div><div class="empty-title">加载失败</div><div>${escapeHtml(error.message)}</div><button type="button" class="btn btn-sm" data-action="retry">重试</button></div>`;
    }
  };

  const openEditor = (item = null) => {
    const data = item?.data || { name: '', avatar: '', date: new Date().toISOString().slice(0, 10), amount: '' };
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <div class="field-row">
        <div class="field">
          <label class="field-label" for="sp-id">文件名 / 条目 ID（不含 .json）</label>
          <input class="input" type="text" id="sp-id" placeholder="留空使用名称" ${item ? 'disabled' : ''}>
        </div>
        <div class="field">
          <label class="field-label" for="sp-name">名称</label>
          <input class="input" type="text" id="sp-name">
        </div>
      </div>
      <div class="field-row">
        <div class="field">
          <label class="field-label" for="sp-amount">金额 / 方式</label>
          <input class="input" type="text" id="sp-amount" placeholder="例如：10￥">
        </div>
        <div class="field">
          <label class="field-label" for="sp-date">日期</label>
          <input class="input" type="date" id="sp-date">
        </div>
      </div>
      <div class="field">
        <label class="field-label" for="sp-avatar">头像 URL（可留空）</label>
        <input class="input" type="text" id="sp-avatar" placeholder="https://… 或 /sponsors/…">
      </div>
    `;
    wrap.querySelector('#sp-id').value = item?.id || '';
    wrap.querySelector('#sp-name').value = data.name || '';
    wrap.querySelector('#sp-amount').value = data.amount || '';
    wrap.querySelector('#sp-date').value = data.date || '';
    wrap.querySelector('#sp-avatar').value = data.avatar || '';

    return openModal({
      title: item ? `编辑赞助者 · ${item.id}` : '添加赞助者',
      content: wrap,
      confirmText: item ? '保存' : '创建',
      onConfirm() {
        const name = wrap.querySelector('#sp-name').value.trim();
        if (!name) {
          toast('请填写名称', { type: 'warning' });
          return { ok: false };
        }
        const payload = {
          name,
          amount: wrap.querySelector('#sp-amount').value.trim(),
          date: wrap.querySelector('#sp-date').value,
          avatar: wrap.querySelector('#sp-avatar').value.trim(),
        };
        if (!item) {
          const id = wrap.querySelector('#sp-id').value.trim();
          if (id) payload.id = id;
        }
        return { ok: true, payload };
      },
    }).then(async ({ ok, payload }) => {
      if (!ok) return;
      try {
        if (item) await api.patch(`/sponsors/${encodeURIComponent(item.id)}`, payload);
        else await api.post('/sponsors', payload);
        toast(item ? '赞助者已保存' : '赞助者已添加', { type: 'success' });
        await load();
      } catch (error) {
        toast(`保存失败：${error.message}`, { type: 'error', duration: 5000 });
      }
    });
  };

  root.addEventListener('click', async (event) => {
    const actionEl = event.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;
    if (action === 'new') return openEditor();
    if (action === 'retry' || action === 'clear') {
      if (action === 'clear') {
        state.search = '';
        searchEl.value = '';
      }
      return load();
    }
    const card = event.target.closest('.person-card');
    const item = state.items.find((s) => s.id === card?.dataset.id);
    if (!item) return;
    if (action === 'edit') openEditor(item);
    if (action === 'delete') {
      const ok = await confirmDialog({
        title: '删除赞助记录',
        message: `确认删除「${item.data.name || item.id}」的赞助记录？`,
        note: `${item.id}.json`,
        confirmText: '删除',
        danger: true,
      });
      if (!ok) return;
      try {
        const result = await api.delete(`/sponsors/${encodeURIComponent(item.id)}`);
        await load();
        toast('赞助记录已删除', {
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
      } catch (error) {
        toast(`删除失败：${error.message}`, { type: 'error', duration: 4500 });
      }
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

  await load();
  return { formatDate };
}
