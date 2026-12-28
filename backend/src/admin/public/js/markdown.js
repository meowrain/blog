// Self-contained Markdown renderer for the admin preview.
// No external dependency: works fully offline and mirrors the blog's most
// common syntax (headings, emphasis, code fences, GFM tables, task lists,
// blockquotes, admonitions, wikilinks, images, links, math kept verbatim).
// Output is sanitized before being inserted into the DOM.

import { resolveAssetUrl } from './assets.js';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/\n/g, ' ');
}

const SAFE_URL_RE = /^(https?:|mailto:|tel:|#|\/|\.\/|\.\.\/|[^:]*$)/i;

function safeUrl(url) {
  const trimmed = String(url ?? '').trim();
  if (!trimmed) return '';
  return SAFE_URL_RE.test(trimmed) ? trimmed : '';
}

// ---------------------------------------------------------------------------
// Inline rendering
// ---------------------------------------------------------------------------

function renderInline(text) {
  const placeholders = [];
  const stash = (html) => {
    const token = `\u0000PH${placeholders.length}\u0000`;
    placeholders.push(html);
    return token;
  };

  let out = String(text ?? '');

  // 1. Inline code first, so nothing inside is transformed.
  out = out.replace(/(`+)([\s\S]*?)\1/g, (match, ticks, code) => {
    const cleaned = code.replace(/^ /, '').replace(/ $/, '');
    return stash(`<code>${escapeHtml(cleaned)}</code>`);
  });

  // 2. Inline math $...$ (shown verbatim, escaped).
  out = out.replace(/\$([^$\n]+)\$/g, (match, expr) => stash(`<span class="md-math">$${escapeHtml(expr)}$</span>`));

  // 3. Images and links.
  out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (match, alt, src) => {
    const safe = safeUrl(src);
    if (!safe) return stash(`<span class="md-image-missing">[图片: ${escapeHtml(alt || src)}]</span>`);
    return stash(`<img src="${escapeAttr(resolveAssetUrl(safe))}" alt="${escapeAttr(alt)}" loading="lazy">`);
  });

  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (match, label, href) => {
    const safe = safeUrl(href);
    const inner = renderInline(label);
    if (!safe) return stash(inner);
    return stash(`<a href="${escapeAttr(safe)}" target="_blank" rel="noopener noreferrer">${inner}</a>`);
  });

  // 4. Wikilinks [[slug]] / [[slug|text]] / [[slug#heading]].
  out = out.replace(/\[\[([^\]|#]+)(?:#([^\]|]+))?(?:\|([^\]]+))?\]\]/g, (match, slug, anchor, label) => {
    const textLabel = label || (anchor ? `${slug}#${anchor}` : slug);
    return stash(`<span class="md-wikilink" title="站内双链">${escapeHtml(textLabel)}</span>`);
  });

  // 5. Autolinks <https://...> and standalone URLs.
  out = out.replace(/<((?:https?:|mailto:)[^>]+)>/g, (match, url) => {
    return stash(`<a href="${escapeAttr(safeUrl(url))}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>`);
  });

  // 6. Escape remaining HTML.
  out = escapeHtml(out);

  // 7. Inline formatting.
  out = out.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  out = out.replace(/(^|[^\w])_([^_\n]+)_/g, '$1<em>$2</em>');
  out = out.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  out = out.replace(/==([^=\n]+)==/g, '<mark>$1</mark>');

  // 8. Hard line breaks from trailing two spaces or backslash.
  out = out.replace(/ {2,}\n/g, '<br>').replace(/\\\n/g, '<br>');

  // 9. Restore placeholders.
  out = out.replace(/\u0000PH(\d+)\u0000/g, (match, index) => placeholders[Number(index)] ?? '');
  return out;
}

// ---------------------------------------------------------------------------
// Code fence highlighting (lightweight tokenizer)
// ---------------------------------------------------------------------------

const KEYWORDS = {
  js: ['const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'class', 'import', 'export', 'from', 'async', 'await', 'new', 'try', 'catch', 'throw', 'typeof', 'in', 'of', 'this', 'null', 'undefined', 'true', 'false'],
  ts: ['const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'class', 'import', 'export', 'from', 'async', 'await', 'new', 'try', 'catch', 'throw', 'typeof', 'interface', 'type', 'enum', 'public', 'private', 'readonly', 'this', 'null', 'undefined', 'true', 'false', 'as', 'extends', 'implements'],
  java: ['public', 'private', 'protected', 'class', 'interface', 'enum', 'static', 'final', 'void', 'int', 'long', 'boolean', 'double', 'float', 'String', 'new', 'return', 'if', 'else', 'for', 'while', 'try', 'catch', 'throw', 'throws', 'import', 'package', 'extends', 'implements', 'this', 'null', 'true', 'false', 'synchronized', 'volatile'],
  go: ['func', 'package', 'import', 'return', 'if', 'else', 'for', 'range', 'var', 'const', 'type', 'struct', 'interface', 'map', 'chan', 'go', 'defer', 'select', 'switch', 'case', 'default', 'nil', 'true', 'false'],
  py: ['def', 'class', 'return', 'if', 'elif', 'else', 'for', 'while', 'import', 'from', 'as', 'with', 'try', 'except', 'raise', 'lambda', 'None', 'True', 'False', 'and', 'or', 'not', 'in', 'is', 'pass', 'yield'],
  python: ['def', 'class', 'return', 'if', 'elif', 'else', 'for', 'while', 'import', 'from', 'as', 'with', 'try', 'except', 'raise', 'lambda', 'None', 'True', 'False', 'and', 'or', 'not', 'in', 'is', 'pass', 'yield'],
  sql: ['SELECT', 'FROM', 'WHERE', 'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE', 'CREATE', 'TABLE', 'JOIN', 'LEFT', 'RIGHT', 'INNER', 'ON', 'GROUP', 'BY', 'ORDER', 'LIMIT', 'AND', 'OR', 'NOT', 'NULL', 'AS', 'DISTINCT', 'INDEX', 'PRIMARY', 'KEY'],
  sh: ['echo', 'cd', 'ls', 'cat', 'grep', 'export', 'if', 'then', 'fi', 'for', 'do', 'done', 'while', 'function', 'return', 'source'],
  bash: ['echo', 'cd', 'ls', 'cat', 'grep', 'export', 'if', 'then', 'fi', 'for', 'do', 'done', 'while', 'function', 'return', 'source'],
  yaml: ['true', 'false', 'null'],
  json: ['true', 'false', 'null'],
  css: ['color', 'background', 'margin', 'padding', 'display', 'flex', 'grid', 'border', 'font', 'width', 'height', 'position'],
  html: [],
  xml: [],
};

const ALIAS = { javascript: 'js', typescript: 'ts', golang: 'go', zsh: 'sh', shell: 'sh', yml: 'yaml', vue: 'html', svelte: 'html', jsx: 'js', tsx: 'ts' };

function highlight(code, lang) {
  const key = ALIAS[(lang || '').toLowerCase()] || (lang || '').toLowerCase();
  const keywords = new Set(KEYWORDS[key] || []);
  if (!keywords.size && !['js', 'ts', 'java', 'go', 'py', 'python', 'json', 'css', 'html', 'xml', 'yaml'].includes(key)) {
    return escapeHtml(code);
  }
  const strings = key === 'json';
  const out = [];
  let i = 0;
  const push = (kind, value) => out.push(`<span class="tok-${kind}">${escapeHtml(value)}</span>`);

  while (i < code.length) {
    const rest = code.slice(i);

    // Line comment
    const lineComment = key === 'py' || key === 'python' ? rest.match(/^#.*/) : rest.match(/^(\/\/|\/\/\/).*/);
    if (lineComment) {
      push('comment', lineComment[0]);
      i += lineComment[0].length;
      continue;
    }
    // Block comment
    const blockComment = rest.match(/^\/\*[\s\S]*?\*\//);
    if (blockComment) {
      push('comment', blockComment[0]);
      i += blockComment[0].length;
      continue;
    }
    // Strings
    const str = rest.match(/^("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)/);
    if (str) {
      push('string', str[0]);
      i += str[0].length;
      continue;
    }
    // Numbers
    const num = rest.match(/^\b\d+(?:\.\d+)?\b/);
    if (num) {
      push('number', num[0]);
      i += num[0].length;
      continue;
    }
    // Words
    const word = rest.match(/^[A-Za-z_$][\w$]*/);
    if (word) {
      if (keywords.has(word[0])) push('keyword', word[0]);
      else push('plain', word[0]);
      i += word[0].length;
      continue;
    }
    push('plain', code[i]);
    i += 1;
  }
  void strings;
  return out.join('');
}

// ---------------------------------------------------------------------------
// Block rendering
// ---------------------------------------------------------------------------

function renderTable(rows, align) {
  const cells = (row) => row.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map((c) => c.trim());
  const head = cells(rows[0]);
  const body = rows.slice(2).map((row) => cells(row));
  const alignAttr = (i) => (align[i] ? ` style="text-align:${align[i]}"` : '');
  const html = [`<table><thead><tr>${head.map((c, i) => `<th${alignAttr(i)}>${renderInline(c)}</th>`).join('')}</tr></thead><tbody>`];
  for (const row of body) {
    html.push(`<tr>${row.map((c, i) => `<td${alignAttr(i)}>${renderInline(c)}</td>`).join('')}</tr>`);
  }
  html.push('</tbody></table>');
  return html.join('');
}

function isTableRow(line) {
  return /^\s*\|.*\|\s*$/.test(line) || (line.includes('|') && /\|\s*:?-{3,}:?\s*\|/.test(line));
}

function renderBlocks(lines, inList = false) {
  const html = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Blank line
    if (/^\s*$/.test(line)) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fence = line.match(/^(\s*)(`{3,}|~{3,})\s*([\w+-]*)\s*$/);
    if (fence) {
      const marker = fence[2][0];
      const lang = fence[3] || '';
      const indent = fence[1].length;
      const body = [];
      i += 1;
      while (i < lines.length && !new RegExp(`^\\s*${marker}{3,}\\s*$`).test(lines[i])) {
        body.push(indent ? lines[i].slice(indent) : lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      const raw = body.join('\n');
      const label = lang ? `<div class="code-lang">${escapeHtml(lang)}</div>` : '';
      html.push(`<div class="code-block">${label}<pre><code>${highlight(raw, lang)}</code></pre></div>`);
      continue;
    }

    // Heading
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      html.push(`<h${level}>${renderInline(heading[2].trim())}</h${level}>`);
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      html.push('<hr>');
      i += 1;
      continue;
    }

    // Blockquote (incl. GitHub admonitions)
    if (/^\s*>\s?/.test(line)) {
      const body = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        body.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      const first = body[0] && body[0].match(/^\[!(\w+)\]\s*(.*)$/);
      if (first) {
        const kind = first[1].toLowerCase();
        const title = first[2] || { note: '注意', tip: '提示', warning: '警告', important: '重要', caution: '小心' }[kind] || kind;
        html.push(`<div class="admonition admonition-${escapeHtml(kind)}"><div class="admonition-title">${escapeHtml(title)}</div><div class="admonition-body">${renderBlocks(body.slice(1))}</div></div>`);
      } else {
        html.push(`<blockquote>${renderBlocks(body)}</blockquote>`);
      }
      continue;
    }

    // Table
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(lines[i + 1])) {
      const rows = [line, lines[i + 1]];
      const align = lines[i + 1].split('|').filter((c, _, arr) => !(c.trim() === '' && (arr.length > 2))).map((c) => {
        const t = c.trim();
        if (t.startsWith(':') && t.endsWith(':')) return 'center';
        if (t.endsWith(':')) return 'right';
        if (t.startsWith(':')) return 'left';
        return '';
      });
      i += 2;
      while (i < lines.length && lines[i].includes('|') && !/^\s*$/.test(lines[i])) {
        rows.push(lines[i]);
        i += 1;
      }
      html.push(renderTable(rows, align));
      continue;
    }

    // Unordered / ordered / task list
    const listItem = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    if (listItem) {
      const ordered = /\d/.test(listItem[2]);
      const start = ordered ? Number.parseInt(listItem[2], 10) : 1;
      const items = [];
      const indent = listItem[1].length;
      while (i < lines.length) {
        const cur = lines[i].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
        if (cur && cur[1].length === indent) {
          let text = cur[3];
          let checkbox = '';
          const task = text.match(/^\[([ xX])\]\s+(.*)$/);
          if (task) {
            const checked = task[1].toLowerCase() === 'x';
            checkbox = `<input type="checkbox" disabled${checked ? ' checked' : ''}> `;
            text = task[2];
          }
          // Continuation lines indented deeper belong to this item; nested
          // list items are collected too and rendered recursively.
          const extra = [];
          i += 1;
          while (i < lines.length) {
            const next = lines[i];
            if (/^\s*$/.test(next)) {
              // A blank line only continues the item if the list resumes indented.
              const following = lines[i + 1];
              if (following !== undefined && following.search(/\S/) > indent && /^(\s*)([-*+]|\d+[.)])\s+/.test(following)) {
                extra.push('');
                i += 1;
                continue;
              }
              break;
            }
            if (next.search(/\S/) <= indent) break;
            extra.push(next.slice(Math.min(next.length, indent + 2)));
            i += 1;
          }
          if (extra.length && extra[0] === '') extra.shift();
          const nested = extra.length ? `<div class="md-list-extra">${renderBlocks(extra, true)}</div>` : '';
          items.push(`<li>${checkbox}${renderInline(text)}${nested}</li>`);
          continue;
        }
        if (/^\s*$/.test(lines[i]) && i + 1 < lines.length && /^(\s*)([-*+]|\d+[.)])\s+/.test(lines[i + 1]) && lines[i + 1].search(/\S/) === indent) {
          // Loose list: same-kind item continues after a blank line.
          const nextIsOrdered = /^\s*\d/.test(lines[i + 1]);
          if (nextIsOrdered === ordered) {
            i += 1;
            continue;
          }
          break;
        }
        break;
      }
      html.push(ordered ? `<ol${start !== 1 ? ` start="${start}"` : ''}>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`);
      continue;
    }

    // Custom directive :::github[repo](url)
    const directive = line.match(/^:::(\w+)(?:\[([^\]]*)\])?(?:\(([^)]*)\))?\s*$/);
    if (directive) {
      i += 1;
      while (i < lines.length && !/^:::\s*$/.test(lines[i])) i += 1;
      if (i < lines.length) i += 1;
      html.push(`<div class="md-directive"><span class="md-directive-kind">${escapeHtml(directive[1])}</span> ${escapeHtml(directive[2] || '')} <span class="md-directive-link">${escapeHtml(directive[3] || '')}</span></div>`);
      continue;
    }

    // Math block $$ ... $$
    if (/^\s*\$\$\s*$/.test(line)) {
      const body = [];
      i += 1;
      while (i < lines.length && !/^\s*\$\$\s*$/.test(lines[i])) {
        body.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      html.push(`<pre class="md-math-block">${escapeHtml(body.join('\n'))}</pre>`);
      continue;
    }

    // Paragraph: collect until blank line or a block start.
    const para = [line];
    i += 1;
    while (
      i < lines.length &&
      !/^\s*$/.test(lines[i]) &&
      !/^(#{1,6})\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^(\s*)(`{3,}|~{3,})/.test(lines[i]) &&
      !/^(\s*)([-*+]|\d+[.)])\s+/.test(lines[i]) &&
      !/^\s*([-*_])(\s*\1){2,}\s*$/.test(lines[i]) &&
      !(lines[i].includes('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(lines[i + 1]))
    ) {
      para.push(lines[i]);
      i += 1;
    }
    // Preserve soft line breaks inside paragraph as spaces (CommonMark) except
    // explicit two-space/hard breaks already handled in renderInline.
    let htmlText = '';
    for (let p = 0; p < para.length; p += 1) {
      htmlText += renderInline(para[p]);
      if (p < para.length - 1) {
        htmlText += para[p].endsWith('  ') || para[p].endsWith('\\') ? '' : '\n';
      }
    }
    html.push(`<p>${htmlText}</p>`);
  }

  return html.join('\n');
}

/**
 * Render Markdown into sanitized HTML. `rawHtml` in source is escaped (blocked)
 * rather than passed through, matching the preview sanitizer's allow-list spirit.
 */
export function renderMarkdown(markdown) {
  const source = String(markdown ?? '').replace(/\r\n?/g, '\n');
  const html = renderBlocks(source.split('\n'));
  return html || '<p class="md-empty">（无内容）</p>';
}

/** Plain-text excerpt from Markdown (first heading or paragraph text). */
export function markdownExcerpt(markdown, maxLength = 80) {
  const text = String(markdown ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~>-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

export { escapeHtml, escapeAttr };
