/**
 * 正文外链 → 来源脚注：纯字符串处理，零依赖，Node 里能直接跑单测。
 *
 * 系统提示已经要求模型「联网得到的结论要标来源」，但模型写出的是散在正文中间的
 * `[标题](https://…)`，读起来像随手贴的。这里把它们就地换成 `[1](https://…)`，
 * 由 ChatPanel 的 `link_open` 规则渲染成上标，气泡底部再按编号集中列出来源。
 * 模型侧一个字都不用改 —— 只要还在写 Markdown 链接，前端就能自己编号。
 *
 * 几条不变量：
 * - 编号按**首次出现**顺序递增，同一 URL（归一化后）复用同一个编号；
 * - 站内相对链接（`/posts/…`、`#anchor`）、行内代码、围栏代码块里的 URL、
 *   图片 `![alt](url)` 都不参与编号，原样留着；
 * - 判重用归一化键（`normalizeUrl`），**展示**仍用原始 URL；
 * - 流式生成中未闭合的链接语法（`[标题](https:/`）原样吐回去，绝不抛异常；
 * - 一条消息的多个 text part 共享一份编号表：靠 `seen` / `startAt` 传下去，
 *   不能每段各自从 1 开始（见 ChatPanel 的 `citationsOf`）。
 */

/** 同轮 `web_search` 结果里我们关心的字段（用来补标题） */
export interface WebResult {
	url?: string;
	title?: string;
}

/** 一条来源脚注 */
export interface CitationSource {
	/** 正文里的上标编号，从 1 开始 */
	n: number;
	/** 展示用的原始 URL（不归一化） */
	url: string;
	/** web_search 的标题 / 正文链接文字 / 域名，见 pickTitle */
	title: string;
	/** 归一化后的域名，去掉 www. */
	domain: string;
}

export interface CitationOptions {
	/** 起始编号，默认 1；多段 text part 拼接时传上一段的 `next` */
	startAt?: number;
	/** 前面几段已经用过的编号（上一段的 `index`），用于跨段去重 */
	seen?: ReadonlyMap<string, CitationSource>;
	/** 同轮 web_search 的结果，按 URL 匹配标题 */
	results?: readonly WebResult[];
}

export interface CitationResult {
	/** 处理后的 Markdown，脚注位置是 `[n](原始URL)` */
	markdown: string;
	/** 本次**新增**的来源（已存在的 URL 不重复列） */
	sources: CitationSource[];
	/** 下一个可用编号 */
	next: number;
	/** 累计的 归一化 URL → 来源，传给下一段当 `seen` */
	index: Map<string, CitationSource>;
	/** 正文里发出去的 href → 编号，渲染时靠它认出哪些链接是脚注 */
	links: Map<string, number>;
}

/** 追踪参数：判重时忽略，展示时保留 */
const TRACKING_PARAMS = new Set([
	"fbclid",
	"gclid",
	"msclkid",
	"yclid",
	"spm",
	"ref_src",
]);

/** 围栏代码块的开头（含 info string），如 ```` ```js ```` */
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
/** 围栏代码块的收尾：同种字符、不短于开头、后面只有空白 */
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})\s*$/;

/**
 * URL 归一化键：判重只认这个，展示还是原始 URL。
 *
 * 抹平的差异：协议与域名大小写、默认端口、末尾多余的 `/`、`#fragment`、
 * `utm_*` 之类的追踪参数；剩下的查询参数排序后比较（`?a=1&b=2` 与 `?b=2&a=1` 算同一个）。
 * http 与 https **不合并**：它们可能是两个不同的站点配置，合并了容易张冠李戴。
 */
export function normalizeUrl(raw: string): string {
	const trimmed = raw.trim();
	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		// 不是绝对 URL（相对链接、半截链接）：只能按字面比
		return trimmed.toLowerCase();
	}
	const protocol = url.protocol.toLowerCase();
	const host = url.host.toLowerCase();
	let path = url.pathname;
	while (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
	const params = [...url.searchParams.entries()]
		.filter(([key]) => {
			const lower = key.toLowerCase();
			return !lower.startsWith("utm_") && !TRACKING_PARAMS.has(lower);
		})
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
	const search = params.length
		? `?${new URLSearchParams(params).toString()}`
		: "";
	return `${protocol}//${host}${path}${search}`;
}

/** 展示用域名，去掉 www.；认不出来就返回空串 */
export function domainOf(raw: string): string {
	try {
		return new URL(raw.trim()).hostname.replace(/^www\./i, "");
	} catch {
		return "";
	}
}

/**
 * 从一条 `web_search` 工具结果里挖出 `{url, title}`。
 *
 * 元宝搜索返回的是 `{ results: [...] }`；`releases` / `pages` 是别的检索接口的字段名，
 * 顺手一起认掉，补标题这条路不该因为换了接口就断。
 */
export function extractWebResults(content?: string | null): WebResult[] {
	if (!content) return [];
	let parsed: unknown;
	try {
		parsed = JSON.parse(content);
	} catch {
		return [];
	}
	if (!parsed || typeof parsed !== "object") return [];
	const out: WebResult[] = [];
	for (const key of ["results", "releases", "pages"]) {
		const list = (parsed as Record<string, unknown>)[key];
		if (!Array.isArray(list)) continue;
		for (const item of list) {
			if (!item || typeof item !== "object") continue;
			const row = item as Record<string, unknown>;
			const url = typeof row.url === "string" ? row.url.trim() : "";
			if (!url) continue;
			const title = typeof row.title === "string" ? row.title.trim() : "";
			out.push({ url, title });
		}
	}
	return out;
}

/** 链接文字是不是「像个 URL」，这样它就不能当标题用 */
function looksLikeUrl(text: string): boolean {
	return (
		/^https?:\/\//i.test(text) || /^[\w-]+(\.[\w-]+)+([/?#].*)?$/i.test(text)
	);
}

/** 标题优先级：搜索结果标题 → 正文链接文字 → 域名 */
function pickTitle(
	linkText: string,
	raw: string,
	domain: string,
	titles: Map<string, string>,
): string {
	const fromSearch = titles.get(normalizeUrl(raw));
	if (fromSearch) return fromSearch;
	const text = linkText.replace(/\s+/g, " ").trim();
	if (text && text.length > 1 && !looksLikeUrl(text) && text !== domain)
		return text;
	return domain;
}

interface RawLink {
	text: string;
	href: string;
	/** `)` 之后的下标 */
	end: number;
}

/**
 * 从 `line[open] === "["` 开始匹配一个行内链接；不合法就返回 null（原样保留）。
 *
 * 只认 `[文字](目标)` 这一种写法：引用式链接（`[文字][id]`）和裸 URL 不碰，
 * 见文件头的已知限制。
 */
function matchLink(line: string, open: number): RawLink | null {
	if (line[open] !== "[") return null;
	let depth = 0;
	let i = open;
	let closeBracket = -1;
	while (i < line.length) {
		const ch = line[i];
		if (ch === "\\") {
			i += 2;
			continue;
		}
		if (ch === "[") depth++;
		else if (ch === "]") {
			depth--;
			if (depth === 0) {
				closeBracket = i;
				break;
			}
		}
		i++;
	}
	if (closeBracket < 0) return null;
	if (line[closeBracket + 1] !== "(") return null;
	const dest = matchDestination(line, closeBracket + 2);
	if (!dest) return null;
	return {
		text: line.slice(open + 1, closeBracket),
		href: dest.href,
		end: dest.end,
	};
}

/** 解析 `(目标 "标题")` 里的目标部分，`start` 指向 `(` 之后 */
function matchDestination(
	line: string,
	start: number,
): { href: string; end: number } | null {
	let i = start;
	while (i < line.length && (line[i] === " " || line[i] === "\t")) i++;
	let href: string;
	if (line[i] === "<") {
		const close = line.indexOf(">", i + 1);
		if (close < 0) return null;
		href = line.slice(i + 1, close);
		i = close + 1;
	} else {
		const from = i;
		let depth = 0;
		while (i < line.length) {
			const ch = line[i];
			if (ch === "\\") {
				i += 2;
				continue;
			}
			if (ch === "(") depth++;
			else if (ch === ")") {
				if (depth === 0) break;
				depth--;
			} else if (ch === " " || ch === "\t") break;
			i++;
		}
		href = line.slice(from, i);
	}
	while (i < line.length && (line[i] === " " || line[i] === "\t")) i++;
	const titleOpen = line[i];
	if (titleOpen === '"' || titleOpen === "'" || titleOpen === "(") {
		const titleClose = titleOpen === "(" ? ")" : titleOpen;
		let k = i + 1;
		while (k < line.length) {
			if (line[k] === "\\") {
				k += 2;
				continue;
			}
			if (line[k] === titleClose) break;
			k++;
		}
		if (k >= line.length) return null;
		i = k + 1;
		while (i < line.length && (line[i] === " " || line[i] === "\t")) i++;
	}
	if (line[i] !== ")") return null;
	return { href: href.trim(), end: i + 1 };
}

/**
 * 行内代码的收尾下标；找不到配对的等长反引号串就只跳过开头那串。
 *
 * 必须按码点扫：`indexOf` 只认码元，`` `🎉` `` 这种带 emoji 的行内代码
 * 会算出半个代理对，切片时把字符劈成乱码。
 */
function inlineCodeEnd(line: string, start: number): number {
	let runLength = 0;
	while (line[start + runLength] === "`") runLength++;
	const fence = line.slice(start, start + runLength);
	let i = start + runLength;
	while (i < line.length) {
		if (line[i] !== "`") {
			i += 1;
			continue;
		}
		let closing = 0;
		while (line[i + closing] === "`") closing++;
		// 收尾的反引号串必须正好等长：`` `a` `` 和 ``` ``a`` ``` 不能串味
		if (closing === runLength) return i + closing;
		i += closing;
	}
	return start + fence.length;
}

/** 行内重写：跳过代码 / 图片 / 转义，把外链换成脚注 */
function rewriteInline(
	line: string,
	cite: (text: string, href: string) => string | null,
): string {
	let out = "";
	let i = 0;
	while (i < line.length) {
		const ch = line[i];
		if (ch === "\\") {
			out += line.slice(i, i + 2);
			i += 2;
			continue;
		}
		if (ch === "`") {
			const end = inlineCodeEnd(line, i);
			out += line.slice(i, end);
			i = end;
			continue;
		}
		if (ch === "!" && line[i + 1] === "[") {
			// 图片不是来源：整段原样留着（`![alt](url)` 里的 URL 也不许进列表）
			const image = matchLink(line, i + 1);
			if (image) {
				out += line.slice(i, image.end);
				i = image.end;
				continue;
			}
			out += ch;
			i++;
			continue;
		}
		if (ch === "[") {
			const link = matchLink(line, i);
			if (link) {
				const replacement = cite(link.text, link.href);
				out += replacement ?? line.slice(i, link.end);
				i = link.end;
				continue;
			}
			out += ch;
			i++;
			continue;
		}
		out += ch;
		i++;
	}
	return out;
}

export function buildCitations(
	markdown: string,
	options: CitationOptions = {},
): CitationResult {
	if (!markdown) {
		const emptyIndex = new Map<string, CitationSource>(options.seen ?? []);
		return {
			markdown: "",
			sources: [],
			next: nextNumber(emptyIndex, options.startAt),
			index: emptyIndex,
			links: new Map<string, number>(),
		};
	}

	const titles = new Map<string, string>();
	for (const result of options.results ?? []) {
		if (!result?.url) continue;
		const title = (result.title ?? "").trim();
		if (!title) continue;
		const key = normalizeUrl(result.url);
		if (!titles.has(key)) titles.set(key, title);
	}

	const index = new Map<string, CitationSource>(options.seen ?? []);
	let next = nextNumber(index, options.startAt);
	const sources: CitationSource[] = [];
	const links = new Map<string, number>();

	const cite = (text: string, href: string): string | null => {
		const raw = href.trim();
		if (!/^https?:\/\//i.test(raw)) return null;
		const key = normalizeUrl(raw);
		let source = index.get(key);
		if (!source) {
			const domain = domainOf(raw);
			source = {
				n: next,
				url: raw,
				title: pickTitle(text, raw, domain, titles),
				domain,
			};
			next++;
			index.set(key, source);
			sources.push(source);
		}
		// 两种键都记：Markdown 源里的原始串，和归一化后的串（`md.render` 可能把
		// href 稍微改写成百分号编码，归一化键能兜住一部分差异）
		links.set(raw, source.n);
		links.set(key, source.n);
		return `[${source.n}](${emitDestination(raw)})`;
	};

	const out: string[] = [];
	// 围栏代码块的开关状态：整段（含围栏行）原样复制，里面的 URL 一个都不碰
	let fence: { char: string; len: number } | null = null;
	for (const line of markdown.split("\n")) {
		if (fence) {
			out.push(line);
			const close = FENCE_CLOSE.exec(line);
			if (close && close[1][0] === fence.char && close[1].length >= fence.len) {
				fence = null;
			}
			continue;
		}
		const open = FENCE_OPEN.exec(line);
		if (open) {
			fence = { char: open[1][0], len: open[1].length };
			out.push(line);
			continue;
		}
		out.push(rewriteInline(line, cite));
	}

	return { markdown: out.join("\n"), sources, next, index, links };
}

/** 起始编号：给了更大的 startAt 就用它，否则接在已有编号后面 */
function nextNumber(
	index: ReadonlyMap<string, CitationSource>,
	startAt?: number,
): number {
	let max = 0;
	for (const source of index.values()) if (source.n > max) max = source.n;
	const after = max + 1;
	return typeof startAt === "number" && startAt > after ? startAt : after;
}

/**
 * 拼回 Markdown 目标串。含空格 / 括号的 URL 必须用 `<…>` 包住，
 * 否则 `md.render` 会把它截断（Google 的搜索结果链接里带括号是常事）。
 */
function emitDestination(raw: string): string {
	if (!/[\s()]/.test(raw)) return raw;
	if (/[<>]/.test(raw)) return raw;
	return `<${raw}>`;
}

/** `buildCitationsForTexts` 的单段结果 */
export interface CitedPart {
	markdown: string;
	sources: CitationSource[];
	next: number;
}

export interface CitedTexts {
	/** 与输入一一对应 */
	parts: CitedPart[];
	/** 整条消息合并后的来源，按编号升序 */
	sources: CitationSource[];
	/** 正文里发出去的 href → 编号，交给 `md.render(markdown, { citationLinks })` */
	links: Map<string, number>;
}

/**
 * 一条 assistant 消息的多个 text part **统一**编号。
 *
 * 工具调用前后各有一段正文，编号必须整体连续（第二段不能又从 1 开始），
 * 同一个 URL 也只能在列表里出现一次。所以这里只开一张编号表，
 * 逐段往下传 `seen` / `startAt`。
 */
export function buildCitationsForTexts(
	texts: readonly string[],
	results: readonly WebResult[] = [],
): CitedTexts {
	// 每段都从上一段返回的 index 接着往下走（buildCitations 不会改传进去的
	// `seen`，它复制一份），编号因此全局连续、同名 URL 只列一次
	let index = new Map<string, CitationSource>();
	const links = new Map<string, number>();
	const parts: CitedPart[] = [];
	for (const text of texts) {
		const result = buildCitations(text, { results, seen: index });
		index = result.index;
		for (const [href, n] of result.links) links.set(href, n);
		parts.push({
			markdown: result.markdown,
			sources: result.sources,
			next: result.next,
		});
	}
	const sources = [...index.values()].sort((a, b) => a.n - b.n);
	return { parts, sources, links };
}
