/**
 * 气泡里代码块的语言归一化、小缓存与 HTML 拼装 —— 纯字符串处理，不碰 DOM，也不 import shiki。
 *
 * 为什么要单独一个文件：
 * 1. `/chat` 里的代码块是**运行时** markdown-it 渲染出来的（`chat-markdown.ts` 的 fence 规则），
 *    用不上构建期的 expressive-code，所以高亮得在浏览器里现做；
 * 2. shiki 是异步拉进来的（见 `code-highlight-runtime.ts`），拉到的第一帧之前、以及语言包
 *    还在路上的那段窗口里，代码块要照常显示 —— 于是这里负责「灰的那一版」和「彩的那一版」
 *    共用的外壳（语言标签 + 复制按钮 + pre），两种状态只差 pre 里那坨 HTML；
 * 3. 纯逻辑放这儿，`tests/code-highlight.test.ts` 能直接跑，不必把 shiki 拖进 node 测试。
 */

/** 支持的语言（shiki 的语言 id）。运行时按这个名字去拉 `shiki/langs/<id>.mjs` */
export const SUPPORTED_LANGUAGES = [
	"javascript",
	"typescript",
	"jsx",
	"tsx",
	"json",
	"bash",
	"python",
	"css",
	"scss",
	"html",
	"vue",
	"svelte",
	"markdown",
	"yaml",
	"toml",
	"ini",
	"xml",
	"sql",
	"go",
	"rust",
	"java",
	"kotlin",
	"swift",
	"c",
	"cpp",
	"csharp",
	"php",
	"ruby",
	"diff",
	"dockerfile",
] as const;

export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number];

const SUPPORTED = new Set<string>(SUPPORTED_LANGUAGES);

/**
 * 别名 → shiki 语言 id。
 *
 * 只收「人真的会写进 ``` 后面」的那些写法：模型爱写 `ts` / `py` / `sh`，
 * 文章里常见 `yml` / `md` / `golang`。`bash` 与 `shellscript` 是同一个语法
 * （shiki 的 shellscript 语法自己就带 bash/sh/shell/zsh 这组别名），这里统一成 `bash`。
 */
export const CODE_LANGUAGE_ALIASES: Readonly<
	Record<string, SupportedLanguage>
> = {
	js: "javascript",
	mjs: "javascript",
	cjs: "javascript",
	node: "javascript",
	ts: "typescript",
	mts: "typescript",
	cts: "typescript",
	jsonc: "json",
	json5: "json",
	sh: "bash",
	shell: "bash",
	zsh: "bash",
	shellscript: "bash",
	shellsession: "bash",
	console: "bash",
	py: "python",
	python3: "python",
	sass: "scss",
	htm: "html",
	md: "markdown",
	mdx: "markdown",
	yml: "yaml",
	rs: "rust",
	kt: "kotlin",
	kts: "kotlin",
	"c++": "cpp",
	cc: "cpp",
	cxx: "cpp",
	hpp: "cpp",
	"c#": "csharp",
	cs: "csharp",
	rb: "ruby",
	patch: "diff",
	docker: "dockerfile",
	conf: "ini",
	properties: "ini",
	golang: "go",
};

/**
 * 把 fence 后面的语言标记归一成 shiki 的语言 id；不认识就返回 `null`（按纯文本显示）。
 *
 * 认的情况有三类：本身就是受支持的语言 id、命中别名表、大小写/点号/附加参数这些噪声
 * （```TS、```.ts、```ts title="a.ts"```）。认不出来的（```foobar）一律 `null` —— 宁可不
 * 高亮，也不要让 shiki 抛「Language not found」把整条回答带崩。
 */
export function normalizeCodeLang(
	raw: string | null | undefined,
): SupportedLanguage | null {
	if (!raw) return null;
	// info string 里第一个词是语言，后面可以跟 title="…" 之类；`{.ts}` 这种也一并切掉
	const first = raw.trim().split(/[\s{,]/)[0] ?? "";
	const name = first
		.toLowerCase()
		.replace(/^\.+/, "")
		.replace(/[;:]+$/, "");
	if (!name) return null;
	if (SUPPORTED.has(name)) return name as SupportedLanguage;
	return CODE_LANGUAGE_ALIASES[name] ?? null;
}

/** 缓存上限：一条长回答里的代码块 + 流式期间的历史帧，100 条够用也不会涨 */
export const CODE_HIGHLIGHT_CACHE_LIMIT = 100;

/**
 * 超过这个长度就不高亮：shiki 是同步跑的，几万字符的块每帧重算会明显掉帧。
 * 这种体量的代码块本来也没人靠颜色读，纯文本 + 复制按钮更实用。
 */
export const CODE_HIGHLIGHT_MAX_CHARS = 20000;

/**
 * 高亮结果缓存：`lang + "\u0000" + code` → HTML。
 *
 * 流式渲染每追加一个字就把整条消息的代码块重渲染一遍，没有缓存时同一段代码会被反复高亮；
 * 上限内先进先出，够用完事（Map 的插入顺序就是淘汰顺序）。
 */
const highlightCache = new Map<string, string>();

function cacheKey(lang: string, code: string): string {
	return `${lang}\u0000${code}`;
}

/** 取缓存（没命中返回 `undefined` —— 与「缓存了空串」区分开） */
export function readHighlightCache(
	lang: string,
	code: string,
): string | undefined {
	return highlightCache.get(cacheKey(lang, code));
}

/** 写缓存；满了就按插入顺序踢掉最早的一条 */
export function writeHighlightCache(
	lang: string,
	code: string,
	html: string,
): void {
	const key = cacheKey(lang, code);
	// 覆盖写要顺手刷新顺序：重新插到队尾，否则同一条会被反复挤出去
	highlightCache.delete(key);
	highlightCache.set(key, html);
	while (highlightCache.size > CODE_HIGHLIGHT_CACHE_LIMIT) {
		const oldest = highlightCache.keys().next();
		if (oldest.done) break;
		highlightCache.delete(oldest.value);
	}
}

/** 当前缓存条数，测试与调试用 */
export function highlightCacheSize(): number {
	return highlightCache.size;
}

/** 清空缓存（测试用） */
export function clearHighlightCache(): void {
	highlightCache.clear();
}

/** 这段代码值不值得高亮：太长的不进缓存也不高亮（见 CODE_HIGHLIGHT_MAX_CHARS） */
export function isCacheableCode(code: string): boolean {
	return code.length <= CODE_HIGHLIGHT_MAX_CHARS;
}

const HTML_ESCAPES: Readonly<Record<string, string>> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
	"'": "&#39;",
};

/** 转义代码 / 语言标签。markdown-it 默认 fence 规则也做这件事，自定义规则漏了会吃标签 */
export function escapeCodeHtml(text: string): string {
	return text.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch] ?? ch);
}

/** 复制按钮里的两个图标（复制 / 对勾）。`{@html}` 插进来的 DOM 挂不了 `<Icon>`，只能内联 */
const COPY_ICON =
	'<svg class="md-code-icon md-code-icon-copy" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5.9" y="5.9" width="7.2" height="7.2" rx="1.7"/><path d="M10.1 3.9V3.4a1.5 1.5 0 0 0-1.5-1.5H3.9a1.5 1.5 0 0 0-1.5 1.5v4.7a1.5 1.5 0 0 0 1.5 1.5h.5"/></svg>';

const DONE_ICON =
	'<svg class="md-code-icon md-code-icon-done" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.4 8.6l3 3 6.2-6.9"/></svg>';

export interface CodeBlockHtmlParts {
	/** 原始语言标记（```ts 里的 `ts`），只用来显示标签；没有就不显示标签位 */
	lang: string;
	/** 原始代码，高亮没就绪 / 不支持时用它转义成纯文本 */
	code: string;
	/** shiki 出的 `<pre class="shiki …">…</pre>`；`null` 表示这次按纯文本出 */
	highlighted: string | null;
}

/**
 * 代码块的完整外壳：语言标签 + 复制按钮 + pre。
 *
 * 外壳只此一份，灰（`highlighted === null`）与彩（拿到 shiki 的 HTML）走同一条路 ——
 * 两种状态之间只换 pre 里的内容，标签和按钮的位置不会跳。
 */
export function codeBlockHtml(parts: CodeBlockHtmlParts): string {
	const lang = parts.lang.trim();
	const label = lang
		? `<span class="md-code-lang">${escapeCodeHtml(lang)}</span>`
		: "";
	const head = `<div class="md-code-head">${label}<button type="button" class="md-code-copy" title="复制代码" aria-label="复制代码">${COPY_ICON}${DONE_ICON}</button></div>`;
	const body =
		parts.highlighted ??
		`<pre class="md-code-plain"><code>${escapeCodeHtml(parts.code)}</code></pre>`;
	return `<div class="md-code">${head}${body}</div>`;
}
