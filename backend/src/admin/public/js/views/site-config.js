// 站点配置 (site config): sectioned form over src/config.ts using the field
// metadata provided by GET /api/site-config. Only changed fields are patched.

import { api, icon, escapeHtml, toast, confirmDialog } from '../core.js';

const COLLECTION_FIELDS = new Set([
  'string-list', 'sources', 'favicons', 'official-sites', 'links', 'nav-links', 'playlists',
]);

function getPath(obj, path) {
  let cursor = obj;
  for (const segment of path.split('.')) {
    if (cursor == null) return undefined;
    cursor = cursor[segment];
  }
  return cursor;
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function fieldHint(field) {
  return field.hint ? `<span class="field-hint">${escapeHtml(field.hint)}</span>` : '';
}

// --- structured editors ------------------------------------------------------

function makeRow(fields, item, onChange) {
  const row = document.createElement('div');
  row.className = 'struct-item';
  const body = document.createElement('div');
  body.className = 'struct-fields';
  body.innerHTML = fields.map((f) => `
    <div class="field">
      <label class="field-label">${escapeHtml(f.label)}</label>
      ${f.type === 'select'
        ? `<select class="select select-sm" data-key="${f.key}">${f.options.map((o) => `<option value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</option>`).join('')}</select>`
        : f.type === 'checkbox'
          ? `<label class="check"><input type="checkbox" data-key="${f.key}"> ${escapeHtml(f.checkLabel || '')}</label>`
          : `<input class="input input-sm" data-key="${f.key}" type="${f.type || 'text'}" placeholder="${escapeHtml(f.placeholder || '')}">`}
    </div>`).join('');
  const removeBtn = document.createElement('button');
  removeBtn.type = 'button';
  removeBtn.className = 'btn btn-xs btn-ghost btn-icon struct-remove';
  removeBtn.title = '移除';
  removeBtn.innerHTML = icon('trash', 14);
  removeBtn.addEventListener('click', () => {
    row.remove();
    onChange();
  });

  for (const f of fields) {
    const input = body.querySelector(`[data-key="${f.key}"]`);
    if (!input) continue;
    const value = item?.[f.key];
    if (f.type === 'checkbox') input.checked = Boolean(value);
    else input.value = value === undefined || value === null ? (f.default ?? '') : String(value);
    const handler = () => {
      if (f.type === 'checkbox') item[f.key] = input.checked;
      else if (f.type === 'number') item[f.key] = input.value === '' ? undefined : Number(input.value);
      else item[f.key] = input.value;
      onChange();
    };
    input.addEventListener('input', handler);
    input.addEventListener('change', handler);
  }
  row.appendChild(body);
  row.appendChild(removeBtn);
  row.__read = () => {
    const out = {};
    for (const f of fields) {
      const input = body.querySelector(`[data-key="${f.key}"]`);
      if (!input) continue;
      if (f.type === 'checkbox') out[f.key] = input.checked;
      else if (f.type === 'number') {
        if (input.value !== '') out[f.key] = Number(input.value);
      } else if (input.value !== '') {
        out[f.key] = input.value;
      }
    }
    return out;
  };
  row.__sync = (next) => {
    for (const f of fields) {
      const input = body.querySelector(`[data-key="${f.key}"]`);
      if (!input) continue;
      const value = next?.[f.key];
      if (f.type === 'checkbox') input.checked = Boolean(value);
      else input.value = value === undefined || value === null ? (f.default ?? '') : String(value);
    }
  };
  return row;
}

function createCollectionEditor({ field, value, onChange }) {
  const wrapper = document.createElement('div');
  wrapper.className = 'field';
  wrapper.innerHTML = `<span class="field-label">${escapeHtml(field.label)}</span><div class="struct-list"></div><button type="button" class="btn btn-sm struct-add">${icon('plus', 14)}<span>添加一项</span></button>${fieldHint(field)}`;
  const list = wrapper.querySelector('.struct-list');
  const addBtn = wrapper.querySelector('.struct-add');

  const itemToRow = (item) => {
    if (field.type === 'string-list') {
      const row = document.createElement('div');
      row.className = 'struct-item';
      row.innerHTML = `<div class="struct-fields"><input class="input input-sm" type="text"></div>`;
      const input = row.querySelector('input');
      input.value = item ?? '';
      input.addEventListener('input', () => onChange());
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-xs btn-ghost btn-icon struct-remove';
      btn.innerHTML = icon('trash', 14);
      btn.addEventListener('click', () => { row.remove(); onChange(); });
      row.appendChild(btn);
      row.__read = () => input.value.trim();
      return row;
    }
    if (field.type === 'sources') {
      return makeRow([
        { key: 'name', label: '名称' },
        { key: 'url', label: '图片 URL（可含 {width}）', placeholder: 'https://…/pc?w={width}' },
        { key: 'mobileUrl', label: '移动端 URL（可选）', placeholder: 'https://…/mp' },
      ], item, onChange);
    }
    if (field.type === 'favicons') {
      return makeRow([
        { key: 'src', label: '图标地址', placeholder: '/favicon.ico 或 https://…' },
        { key: 'theme', label: '主题', type: 'select', options: [
          { value: '', label: '通用' },
          { value: 'light', label: '亮色 light' },
          { value: 'dark', label: '暗色 dark' },
        ] },
        { key: 'sizes', label: '尺寸（可选）', placeholder: '32x32' },
      ], item, onChange);
    }
    if (field.type === 'official-sites') {
      return makeRow([
        { key: 'url', label: '地址', placeholder: 'https://…' },
        { key: 'alias', label: '别名', placeholder: 'EdgeOne CN' },
      ], item, onChange);
    }
    if (field.type === 'links') {
      return makeRow([
        { key: 'name', label: '名称' },
        { key: 'icon', label: '图标（如 fa6-brands:github）' },
        { key: 'url', label: '链接' },
      ], item, onChange);
    }
    if (field.type === 'playlists') {
      return makeRow([
        { key: 'id', label: '歌单 ID（纯数字）' },
        { key: 'name', label: '显示名（可选）' },
        { key: 'source', label: '曲库', type: 'select', options: [
          { value: '', label: '网易云（默认）' },
          { value: 'netease', label: '网易云 netease' },
          { value: 'qq', label: 'QQ 音乐 qq' },
        ] },
      ], item, onChange);
    }
    return null;
  };

  // Nav links: recursive structure (name/url/external/children or preset number).
  const createNavRow = (item) => {
    const row = document.createElement('div');
    row.className = 'struct-item';
    row.style.flexDirection = 'column';
    row.innerHTML = `
      <div style="display:flex;gap:8px;align-items:flex-start;width:100%;">
        <div class="struct-fields">
          <div class="field">
            <label class="field-label">类型</label>
            <select class="select select-sm" data-role="kind">
              <option value="link">普通链接 / 分组</option>
              <option value="preset-home">内置：首页（LinkPreset.Home）</option>
              <option value="preset-archive">内置：归档（LinkPreset.Archive）</option>
            </select>
          </div>
          <div class="field-row">
            <div class="field"><label class="field-label">名称</label><input class="input input-sm" data-role="name"></div>
            <div class="field"><label class="field-label">链接 URL</label><input class="input input-sm" data-role="url"></div>
          </div>
          <label class="check"><input type="checkbox" data-role="external"> 外部链接（新窗口打开）</label>
        </div>
        <button type="button" class="btn btn-xs btn-ghost btn-icon struct-remove" title="移除">${icon('trash', 14)}</button>
      </div>
      <div class="nested-box" data-role="children-wrap" hidden>
        <div class="field-label">子链接（分组下拉）</div>
        <div class="struct-list" data-role="children"></div>
        <button type="button" class="btn btn-sm struct-add" data-role="add-child">${icon('plus', 14)}<span>添加子链接</span></button>
      </div>`;
    const kind = row.querySelector('[data-role="kind"]');
    const name = row.querySelector('[data-role="name"]');
    const url = row.querySelector('[data-role="url"]');
    const external = row.querySelector('[data-role="external"]');
    const childrenWrap = row.querySelector('[data-role="children-wrap"]');
    const childrenList = row.querySelector('[data-role="children"]');
    let childState = Array.isArray(item?.children) ? clone(item.children) : null;

    const syncVisibility = () => {
      const isPreset = kind.value !== 'link';
      row.querySelectorAll('.struct-fields .field, .struct-fields .check').forEach((f) => {
        f.style.display = isPreset ? 'none' : '';
      });
      childrenWrap.hidden = kind.value !== 'link';
    };
    kind.value = item === 0 ? 'preset-home' : item === 1 ? 'preset-archive' : 'link';
    name.value = item?.name || '';
    url.value = item?.url || '';
    external.checked = Boolean(item?.external);
    syncVisibility();
    kind.addEventListener('change', () => { syncVisibility(); onChange(); });
    [name, url].forEach((el) => el.addEventListener('input', () => onChange()));
    external.addEventListener('change', () => onChange());

    let childRows = [];
    const setChildren = (items) => {
      if (!childState) childState = [];
      childState.length = 0;
      childState.push(...items);
    };
    childrenList.__syncChildren = (items) => {
      setChildren(items);
      childRows.forEach((r) => r.remove());
      childRows = items.map((child) => createNavRow(child));
      childRows.forEach((r) => childrenList.appendChild(r));
    };
    if (childState) {
      childState.forEach((child) => {
        const childRow = createNavRow(child);
        childRows.push(childRow);
        childrenList.appendChild(childRow);
      });
    }
    row.querySelector('[data-role="add-child"]').addEventListener('click', () => {
      const next = [...(childState || []), { name: '', url: '', external: false }];
      childrenList.__syncChildren(next);
      onChange();
    });
    row.querySelector('.struct-remove').addEventListener('click', () => {
      row.remove();
      onChange();
    });
    row.__read = () => {
      if (kind.value === 'preset-home') return 0;
      if (kind.value === 'preset-archive') return 1;
      const out = { name: name.value.trim(), url: url.value.trim(), external: external.checked };
      if (childRows.length) {
        const kids = childRows.map((r) => r.__read()).filter((x) => x !== 0 && x !== 1);
        if (kids.length) out.children = kids;
      }
      return out;
    };
    row.__sync = (next) => {
      kind.value = next === 0 ? 'preset-home' : next === 1 ? 'preset-archive' : 'link';
      syncVisibility();
      if (typeof next === 'object' && next) {
        name.value = next.name || '';
        url.value = next.url || '';
        external.checked = Boolean(next.external);
        if (Array.isArray(next.children)) {
          const nextChildren = clone(next.children);
          childState.length = 0;
          childState.push(...nextChildren);
          childRows.forEach((r) => r.remove());
          childRows = nextChildren.map((child) => {
            const r = createNavRow(child);
            childrenList.appendChild(r);
            return r;
          });
        }
      }
    };
    return row;
  };

  let rows = [];
  const render = (items) => {
    rows.forEach((row) => row.remove());
    rows = (items || []).map((item) => (field.type === 'nav-links' ? createNavRow(item) : itemToRow(item)));
    rows.forEach((row) => list.appendChild(row));
  };
  const read = () => rows.map((row) => row.__read());
  render(value || []);

  addBtn.addEventListener('click', () => {
    const blank = field.type === 'string-list' ? '' : field.type === 'nav-links' ? { name: '', url: '', external: false } : {};
    const next = [...read(), blank];
    render(next);
    onChange();
  });

  wrapper.addEventListener('input', () => onChange());
  wrapper.addEventListener('change', () => onChange());

  return {
    element: wrapper,
    read,
    write(next) {
      render(next || []);
    },
  };
}

// --- field rendering ----------------------------------------------------------

function createFieldControl(field, initial, onInput) {
  const id = `cfg-${field.path.replace(/[^a-zA-Z0-9]/g, '-')}`;
  if (field.type === 'boolean') {
    const wrap = document.createElement('div');
    wrap.className = 'field';
    wrap.innerHTML = `<label class="switch"><input type="checkbox" id="${id}"><span class="switch-track"></span><span>${escapeHtml(field.label)}</span></label>${fieldHint(field)}`;
    const input = wrap.querySelector('input');
    const effective = initial === undefined ? field.defaultValue : initial;
    input.checked = Boolean(effective);
    input.addEventListener('change', () => onInput(input.checked));
    return { element: wrap, read: () => input.checked, write: (v) => { input.checked = Boolean(v); } };
  }

  if (field.type === 'color-hue') {
    const wrap = document.createElement('div');
    wrap.className = 'field';
    wrap.innerHTML = `<label class="field-label" for="${id}">${escapeHtml(field.label)}</label>
      <div class="color-hue-row">
        <input type="range" id="${id}-range" min="${field.min ?? 0}" max="${field.max ?? 360}" step="${field.step ?? 1}">
        <input class="input input-sm color-hue-num" type="number" id="${id}" min="${field.min ?? 0}" max="${field.max ?? 360}">
        <span class="color-hue-swatch" id="${id}-swatch"></span>
      </div>${fieldHint(field)}`;
    const range = wrap.querySelector(`#${id}-range`);
    const num = wrap.querySelector(`#${id}`);
    const swatch = wrap.querySelector(`#${id}-swatch`);
    const apply = (v, from) => {
      const value = Math.max(0, Math.min(360, Math.round(Number(v) || 0)));
      if (from !== 'range') range.value = String(value);
      if (from !== 'num') num.value = String(value);
      swatch.style.background = `hsl(${value} 65% 55%)`;
      onInput(value);
    };
    range.addEventListener('input', () => apply(range.value, 'range'));
    num.addEventListener('input', () => { if (num.value !== '') apply(num.value, 'num'); });
    apply(initial ?? 0, 'init');
    return { element: wrap, read: () => Number(num.value) || 0, write: (v) => apply(v, 'init') };
  }

  if (field.type === 'select') {
    const wrap = document.createElement('div');
    wrap.className = 'field';
    wrap.innerHTML = `<label class="field-label" for="${id}">${escapeHtml(field.label)}</label><select class="select" id="${id}">${(field.options || []).map((o) => `<option value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</option>`).join('')}</select>${fieldHint(field)}`;
    const select = wrap.querySelector('select');
    const initialStr = initial === undefined || initial === null ? '' : String(initial);
    if (initialStr !== '' && !Array.from(select.options).some((o) => o.value === initialStr)) {
      const option = document.createElement('option');
      option.value = initialStr;
      option.textContent = `${initialStr}（当前值）`;
      select.appendChild(option);
    }
    select.value = initialStr;
    select.addEventListener('change', () => onInput(select.value));
    const numeric = field.options?.some((o) => /^\d+$/.test(o.value));
    return {
      element: wrap,
      read: () => (numeric ? Number(select.value) : select.value),
      write: (v) => { select.value = v === undefined || v === null ? '' : String(v); },
    };
  }

  if (field.type === 'number') {
    const wrap = document.createElement('div');
    wrap.className = 'field';
    wrap.innerHTML = `<label class="field-label" for="${id}">${escapeHtml(field.label)}</label><input class="input" type="number" id="${id}" ${field.min !== undefined ? `min="${field.min}"` : ''} ${field.max !== undefined ? `max="${field.max}"` : ''} ${field.step !== undefined ? `step="${field.step}"` : ''}>${fieldHint(field)}`;
    const input = wrap.querySelector('input');
    input.value = initial === undefined || initial === null ? '' : String(initial);
    input.addEventListener('input', () => {
      if (input.value === '') return;
      const value = Number(input.value);
      if (Number.isFinite(value)) onInput(value);
    });
    return { element: wrap, read: () => (input.value === '' ? undefined : Number(input.value)), write: (v) => { input.value = v === undefined || v === null ? '' : String(v); } };
  }

  if (field.type === 'text') {
    const wrap = document.createElement('div');
    wrap.className = 'field';
    wrap.innerHTML = `<label class="field-label" for="${id}">${escapeHtml(field.label)}</label><textarea class="textarea" id="${id}" rows="3"></textarea>${fieldHint(field)}`;
    const input = wrap.querySelector('textarea');
    input.value = initial ?? '';
    input.addEventListener('input', () => onInput(input.value));
    return { element: wrap, read: () => input.value, write: (v) => { input.value = v ?? ''; } };
  }

  if (COLLECTION_FIELDS.has(field.type)) {
    const editor = createCollectionEditor({ field, value: initial, onChange: onInput });
    return { element: editor.element, read: editor.read, write: editor.write };
  }

  // string
  const wrap = document.createElement('div');
  wrap.className = 'field';
  wrap.innerHTML = `<label class="field-label" for="${id}">${escapeHtml(field.label)}</label><input class="input" type="text" id="${id}" placeholder="${escapeHtml(field.placeholder || '')}" autocomplete="off">${fieldHint(field)}`;
  const input = wrap.querySelector('input');
  input.value = initial ?? '';
  input.addEventListener('input', () => onInput(input.value));
  return { element: wrap, read: () => input.value, write: (v) => { input.value = v ?? ''; } };
}

export async function mount(root, ctx, params) {
  ctx.setBreadcrumb([{ label: '站点配置' }]);
  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">站点配置</h1>
        <p class="page-sub" id="config-summary">读写 src/config.ts · 仅改动字段，保留注释与格式</p>
      </div>
      <div class="head-actions">
        <span class="dirty-dot" id="config-dirty" hidden>● 未保存</span>
        <button type="button" class="btn btn-sm" data-action="reload">${icon('refresh', 14)}<span>重置</span></button>
        <button type="button" class="btn btn-primary btn-sm" data-action="save" id="config-save">${icon('save', 14)}<span>保存更改</span></button>
      </div>
    </div>
    <div id="config-body">
      <div class="card card-pad"><div class="skeleton sk-line" style="width:30%"></div><div class="skeleton sk-line" style="width:80%"></div><div class="skeleton sk-line" style="width:60%;margin:0"></div></div>
    </div>
  `;

  const bodyEl = root.querySelector('#config-body');
  const dirtyEl = root.querySelector('#config-dirty');
  const saveBtn = root.querySelector('#config-save');

  let snapshot = null;
  let controls = new Map(); // path -> control
  let baselineValues = {};
  let dirty = false;
  let saving = false;

  const currentValue = (path) => controls.get(path)?.read();

  const normalizeForField = (field, value) => {
    if (value === undefined) return field.defaultValue ?? null;
    if (typeof value === 'string' && value.trim() === '' && field.type !== 'text') return field.defaultValue ?? null;
    if (typeof value === 'number' && Number.isNaN(value)) return null;
    if (field.type === 'string-list' && Array.isArray(value)) {
      return value.map((v) => String(v).trim()).filter(Boolean);
    }
    if (field.type === 'nav-links' && Array.isArray(value)) {
      const clean = (links) => links.map((link) => {
        if (typeof link === 'number') return link;
        const out = { ...link };
        // `external: false` and omitted `external` mean the same thing.
        if (link.external) out.external = true;
        else delete out.external;
        if (Array.isArray(link.children)) out.children = clean(link.children);
        return out;
      });
      return clean(value);
    }
    if (COLLECTION_FIELDS.has(field.type) && Array.isArray(value)) {
      const dropEmpty = (item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
        const out = {};
        for (const [k, v] of Object.entries(item)) {
          if (v === '' || v === undefined || v === null) continue;
          out[k] = v;
        }
        return out;
      };
      if (['sources', 'favicons', 'official-sites', 'links', 'playlists'].includes(field.type)) {
        return value.map(dropEmpty);
      }
    }
    return value;
  };

  const fieldChanged = (field) => {
    const control = controls.get(field.path);
    if (!control) return false;
    const value = normalizeForField(field, control.read());
    const original = normalizeForField(field, getPath(baselineValues, field.path));
    return JSON.stringify(value) !== JSON.stringify(original);
  };

  const recomputeDirty = () => {
    if (!snapshot) return;
    let nextDirty = false;
    for (const section of snapshot.sections || []) {
      if (section.fields.some(fieldChanged)) {
        nextDirty = true;
        break;
      }
    }
    dirty = nextDirty;
    dirtyEl.hidden = !dirty;
    saveBtn.disabled = !dirty || saving;
  };

  const updateDots = () => {
    if (!snapshot) return;
    for (const section of snapshot.sections || []) {
      const changed = section.fields.some(fieldChanged);
      const dot = root.querySelector(`[data-dot="${CSS.escape(section.key)}"]`);
      if (dot) dot.hidden = !changed;
    }
  };

  function renderInto(data, nav, sectionsEl, queryParams) {
    snapshot = data;
    baselineValues = clone(data.values);
    controls = new Map();
    const sections = data.sections || [];
    const activeKey = queryParams.get('section') || sections[0]?.key || '';
    sectionsEl.innerHTML = '';
    nav.innerHTML = sections.map((section) => `
      <button type="button" data-section="${escapeHtml(section.key)}" class="${section.key === activeKey ? 'active' : ''}">
        <span>${escapeHtml(section.title)}</span>
        <span class="changed-dot" data-dot="${escapeHtml(section.key)}" hidden></span>
      </button>`).join('');

    for (const section of sections) {
      const card = document.createElement('section');
      card.className = 'card config-section';
      card.id = `cfg-section-${section.key.replace(/[^a-zA-Z0-9]/g, '-')}`;
      card.innerHTML = `
        <div class="card-pad">
          <div class="config-section-head">
            <h2 class="card-title">${escapeHtml(section.title)}</h2>
            <p class="card-desc">${escapeHtml(section.description)}</p>
          </div>
          <div class="cfg-fields" style="display:flex;flex-direction:column;gap:14px;"></div>
        </div>`;
      const fieldsEl = card.querySelector('.cfg-fields');

      let row = null;
      let inRow = 0;
      const isWide = (field) => COLLECTION_FIELDS.has(field.type) || field.type === 'text' || field.type === 'color-hue';
      for (const field of section.fields) {
        const initial = getPath(data.values, field.path);
        const control = createFieldControl(field, initial, () => {
          recomputeDirty();
          updateDots();
        });
        controls.set(field.path, control);
        if (!isWide(field)) {
          if (!row || inRow >= 2) {
            row = document.createElement('div');
            row.className = 'field-row';
            fieldsEl.appendChild(row);
            inRow = 0;
          }
          row.appendChild(control.element);
          inRow += 1;
          continue;
        }
        row = null;
        inRow = 0;
        fieldsEl.appendChild(control.element);
      }

      for (const [name, reason] of Object.entries(data.unsupported || {}).filter(([n]) => n === section.key)) {
        const warn = document.createElement('div');
        warn.className = 'health-item';
        warn.innerHTML = `<span class="dot off"></span><span>${escapeHtml(name)} 使用了无法静态解析的写法，前端只读：${escapeHtml(reason)}</span>`;
        fieldsEl.appendChild(warn);
      }
      sectionsEl.appendChild(card);
    }

    const known = new Set(sections.map((s) => s.key));
    const extras = Object.entries(data.unsupported || {}).filter(([name]) => !known.has(name));
    if (extras.length) {
      const card = document.createElement('section');
      card.className = 'card config-section';
      card.innerHTML = `<div class="card-pad"><h2 class="card-title">只读 / 未支持</h2><p class="card-desc">以下配置项使用了前端无法静态解析的表达式，请在源文件中手动修改。</p>${extras.map(([name, reason]) => `<div class="health-item"><span class="dot off"></span><span>${escapeHtml(name)}：${escapeHtml(reason)}</span></div>`).join('')}</div>`;
      sectionsEl.appendChild(card);
    }

    nav.onclick = (event) => {
      const btn = event.target.closest('[data-section]');
      if (!btn) return;
      const key = btn.dataset.section;
      nav.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
      document.getElementById(`cfg-section-${key.replace(/[^a-zA-Z0-9]/g, '-')}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      history.replaceState(null, '', `#/site-config?section=${encodeURIComponent(key)}`);
    };

    updateDots();
    recomputeDirty();
  }

  const save = async () => {
    if (saving || !dirty) return;
    const patch = {};
    const invalid = [];
    for (const section of snapshot.sections || []) {
      for (const field of section.fields) {
        if (!fieldChanged(field)) continue;
        const control = controls.get(field.path);
        const raw = control.read();
        if (raw === undefined) {
          if (field.type === 'number') {
            invalid.push(`${field.label} 不能为空`);
            continue;
          }
          // Optional fields that resolve to undefined are simply cleared.
          patch[field.path] = null;
          continue;
        }
        let value = normalizeForField(field, raw);
        if (field.type === 'links' && Array.isArray(value)) {
          value = value.filter((item) => item && (item.name || item.url));
        }
        if (field.type === 'select' && field.options?.every((o) => /^\d+$/.test(o.value))) {
          value = Number(value);
        }
        patch[field.path] = value;
      }
    }
    if (invalid.length) {
      toast(invalid.join('；'), { type: 'warning', duration: 5000 });
      return;
    }
    if (Object.keys(patch).length === 0) return;

    const ok = await confirmDialog({
      title: '保存站点配置',
      message: `将修改 src/config.ts 中的 ${Object.keys(patch).length} 个配置项。写入前会自动备份，注释和未修改的格式保持不变。`,
      confirmText: '保存',
    });
    if (!ok) return;

    saving = true;
    saveBtn.disabled = true;
    const original = saveBtn.innerHTML;
    saveBtn.innerHTML = '<span>保存中…</span>';
    try {
      const data = await api.patch('/site-config', patch);
      snapshot = data;
      baselineValues = clone(data.values);
      dirty = false;
      dirtyEl.hidden = true;
      // Re-render with server truth so normalized values show up.
      const nav = root.querySelector('#config-nav');
      const sectionsEl = root.querySelector('#config-sections');
      renderInto(data, nav, sectionsEl, new URLSearchParams(location.hash.split('?')[1] || ''));
      root.querySelector('#config-summary').textContent = `读写 ${data.filePath} · 已保存 · 上次修改 ${new Date(data.updatedAt).toLocaleString('zh-CN')}`;
      toast(`站点配置已保存（${Object.keys(patch).length} 项）`, { type: 'success', duration: 4000 });
    } catch (error) {
      toast(`保存失败：${error.message}`, { type: 'error', duration: 6000 });
    } finally {
      saving = false;
      saveBtn.innerHTML = original;
      saveBtn.disabled = !dirty;
    }
  };

  root.addEventListener('click', async (event) => {
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (!action) return;
    if (action === 'reload') {
      if (dirty) {
        const ok = await confirmDialog({
          title: '放弃未保存的修改？',
          message: '重新加载将以磁盘上的 src/config.ts 为准。',
          confirmText: '放弃修改',
          cancelText: '继续编辑',
          danger: true,
        });
        if (!ok) return;
      }
      dirty = false;
      await load();
    }
    if (action === 'save') save();
  });

  const onKeydown = (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      save();
    }
  };
  document.addEventListener('keydown', onKeydown);
  const onBeforeUnload = (event) => {
    if (dirty) {
      event.preventDefault();
      event.returnValue = '';
    }
  };
  window.addEventListener('beforeunload', onBeforeUnload);

    const load = async () => {
    root.querySelector('#config-body').innerHTML = '<div class="card card-pad"><div class="skeleton sk-line" style="width:30%"></div><div class="skeleton sk-line" style="width:80%"></div><div class="skeleton sk-line" style="width:60%;margin:0"></div></div>';
    try {
      const data = await api.get('/site-config');
      root.querySelector('#config-body').innerHTML = '<div class="config-layout"><nav class="config-nav" id="config-nav"></nav><div class="config-sections" id="config-sections"></div></div>';
      renderInto(data, root.querySelector('#config-nav'), root.querySelector('#config-sections'), params);
      root.querySelector('#config-summary').textContent = `读写 ${data.filePath} · 仅改动字段，保留注释与格式 · 上次修改 ${new Date(data.updatedAt).toLocaleString('zh-CN')}`;
    } catch (error) {
      root.querySelector('#config-body').innerHTML = `<div class="card error-state"><div class="empty-icon">${icon('alert', 22)}</div><div class="empty-title">加载站点配置失败</div><div>${escapeHtml(error.message)}</div><button type="button" class="btn btn-sm" data-action="reload">重试</button></div>`;
    }
  };
  await load();

  return {
    cleanup() {
      document.removeEventListener('keydown', onKeydown);
      window.removeEventListener('beforeunload', onBeforeUnload);
    },
  };
}
