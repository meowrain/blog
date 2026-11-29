/**
 * 聊天气泡里的 Markdown 渲染器 —— `/chat` 面板和右下角的胶囊助手共用一套，
 * 这样模型在两处吐同一个公式、同一条链接，样式和行为不会分叉。纯字符串处理，不碰 DOM。
 *
 * 这里定死四件事：
 *
 * 1. 表格包一层 `.table-wrap`（见 markdown-table.ts）。文章侧由 `rehype-table-wrap` 负责，
 *    两边排版保持一致，滚动容器都放在 table 外面。
 * 2. 来源脚注：`[1](url)` 渲染成 `<sup><a class="md-cite">1</a></sup>`，样式见
 *    markdown-extend.styl。规则本身能跑单测 —— `link_open` / `link_close` 这对钩子
 *    容易写坏，出问题又只表现为「上标多了个闭合标签」这种视觉 bug。
 * 3. 公式用 `@vscode/markdown-it-katex`，跟文章侧 `rehype-katex` 一样认 `$...$` / `$$...$$`。
 *    插件按需加载（见 `createChatMarkdownWithMath`）：文章侧的 KaTeX 是构建期 `rehype-katex`
 *    跑出来的，客户端只引了 `katex/dist/katex.css`，公式的 JS 从来不在包里；静态 import 会让
 *    全站每页多背 ~81KB gzip 的 JS，就为了一个大多数人不会碰到的公式。
 * 4. 没写完的 `$` / `$$` 先当字面量（见 `renderChatMarkdown`）。`part.content` 是逐字追加的，
 *    半截公式每追加一个字就重渲染一次，不兜住的话整段文字会在「原文 / 半截公式 / 红色报错」
 *    之间反复跳。
 *
 * 与 `link_open` 规则的交互（这是本文件最容易踩的地方）：
 * 1. 外链按需补 `target="_blank" rel="noopener noreferrer"`（`externalLinksInNewTab`）；
 * 2. 命中的脚注再包一层 `<sup>`，并加 `md-cite` 类；
 * 3. `link_open` 只能返回开标签，`</sup>` 得由 `link_close` 补 —— 所以后者要往回
 *    找配对的那个 `link_open`，再决定收不收 `sup`。行内链接不嵌套，最近的一个就是它。
 */

import MarkdownIt from "markdown-it";
import type Token from "markdown-it/lib/token.mjs";
import { normalizeUrl } from "./citations.ts";
import {
	type SupportedLanguage,
	codeBlockHtml,
	normalizeCodeLang,
} from "./code-highlight.ts";
import { wrapMarkdownTables } from "./markdown-table.ts";

/** 渲染时传进来的附加信息：脚注 href → 编号 */
export interface MarkdownEnv {
	/** `buildCitations` 的 `links`，键是正文里发出去的原始 href */
	citationLinks?: Map<string, number>;
}

export interface ChatMarkdownOptions {
	/** 正文里的 http(s) 链接是否新窗口打开（/chat 要，胶囊助手保持原样） */
	externalLinksInNewTab?: boolean;
	/**
	 * 代码块高亮钩子（见 `installCodeFence`）：给原始代码和归一化后的语言，返回 pre 的 HTML；
	 * 返回 `null` 表示「这次给不了高亮」，代码块按纯文本显示。不传就完全保持改动前的行为。
	 *
	 * 钩子必须是**纯出 HTML** 的：`/chat` 传的是 shiki 运行时（异步就绪），
	 * 胶囊助手不传，全站每页就不必背一份高亮器。
	 */
	highlightCode?: (code: string, lang: SupportedLanguage) => string | null;
}

/** href 命中脚注表吗？命中就返回编号 */
export function citationNumber(
	href: string,
	env: MarkdownEnv,
): number | undefined {
	const links = env.citationLinks;
	if (!links?.size || !href) return undefined;
	const direct = links.get(href);
	if (direct) return direct;
	// markdown-it 会把 href 稍微规整（百分号编码、实体解码），拿归一化键再兜一次
	return links.get(normalizeUrl(href));
}

/**
 * `tokens[idx]` 这条 link_open 是不是我们生成的脚注？
 *
 * 光看 href 不够：正文里另有一处裸 URL（`linkify` 自动转成的链接）恰好是同一条来源时，
 * 那个链接的 href 也在表里，会被误包成上标、显示成一串上浮的网址。
 * 所以还要核一个条件 —— 紧跟其后的文字必须正好是那个编号。
 */
export function citationAt(
	tokens: Token[],
	idx: number,
	env: MarkdownEnv,
): number | undefined {
	if (tokens[idx]?.type !== "link_open") return undefined;
	const text = tokens[idx + 1];
	// 脚注的文字就是编号本身（`[1](url)`）；裸 URL 链接的文字是那串网址
	if (text?.type !== "text" || !/^\d+$/.test(text.content)) return undefined;
	const n = citationNumber(tokens[idx].attrGet("href") ?? "", env);
	return n && Number(text.content) === n ? n : undefined;
}

/**
 * 代码块：语言标签 + 复制按钮 + （可选）语法高亮。
 *
 * 只在传了 `highlightCode` 时接管 fence —— 胶囊助手不传，那里保持 markdown-it
 * 的默认输出（`<pre><code class="language-x">`），全站每页就不必背一份 shiki。
 *
 * 三件事必须自己做，不能指望默认规则：
 * 1. **转义**：默认 fence 会 `escapeHtml`，接管后同样要转（见 `codeBlockHtml`），
 *    否则 `<div>` 这类代码会被浏览器当标签吃掉；
 * 2. **半截 fence**：流式生成时围栏可能还没收尾，markdown-it 已经把剩下的都当代码
 *    （`token.content` 照样有值），这里不需要特判；
 * 3. **高亮可以缺席**：钩子返回 `null`（shiki 还没到位 / 语言包在路上 / 这段太长）时
 *    退回纯文本，外壳完全不变 —— 就绪后重渲染一次就变彩，中间不闪。
 */
function installCodeFence(
	md: MarkdownIt,
	highlightCode: NonNullable<ChatMarkdownOptions["highlightCode"]>,
): void {
	md.renderer.rules.fence = (tokens, idx, opts, env, self) => {
		const token = tokens[idx];
		const info = token.info ? token.info.trim() : "";
		// fence 后面的第一个词才是语言，`ts title="a.ts"` 只取 `ts`
		const label = info.split(/\s+/)[0] ?? "";
		const lang = normalizeCodeLang(label);
		// 围栏正文固定以换行收尾（` ```ts\ncode\n ``` `），去掉那一个换行免得高亮多出一行空行
		const code = token.content.replace(/\n$/, "");
		const highlighted = lang ? highlightCode(code, lang) : null;
		return codeBlockHtml({ lang: label, code, highlighted });
	};
}

/**
 * 给一个实例装上「表格 wrap + 外链新窗口 + 脚注上标」三套规则。
 *
 * 三种实例（纯 Markdown / 带公式 / 单例 `md`）都从它来，规则只在这里写一次。
 */
export function createChatMarkdown(
	options: ChatMarkdownOptions = {},
): MarkdownIt {
	const md: MarkdownIt = new MarkdownIt({ breaks: true, linkify: true });
	wrapMarkdownTables(md);
	if (options.highlightCode) installCodeFence(md, options.highlightCode);

	const defaultLinkOpen: NonNullable<(typeof md.renderer.rules)["link_open"]> =
		md.renderer.rules.link_open ??
		((tokens, idx, opts, _env, self) => self.renderToken(tokens, idx, opts));
	md.renderer.rules.link_open = (tokens, idx, opts, env, self) => {
		const href = tokens[idx].attrGet("href") ?? "";
		// 外链一律新窗口打开（站内相对链接照旧）
		if (options.externalLinksInNewTab && /^https?:\/\//i.test(href)) {
			tokens[idx].attrSet("target", "_blank");
			tokens[idx].attrSet("rel", "noopener noreferrer");
		}
		const n = citationAt(tokens, idx, env as MarkdownEnv);
		if (!n) return defaultLinkOpen(tokens, idx, opts, env, self);
		// 脚注：`[n](url)` → `<sup><a class="md-cite">n</a></sup>`
		tokens[idx].attrJoin("class", "md-cite");
		return `<sup>${defaultLinkOpen(tokens, idx, opts, env, self)}`;
	};

	const defaultLinkClose: NonNullable<
		(typeof md.renderer.rules)["link_close"]
	> =
		md.renderer.rules.link_close ??
		((tokens, idx, opts, _env, self) => self.renderToken(tokens, idx, opts));
	md.renderer.rules.link_close = (tokens, idx, opts, env, self) => {
		// 往回找配对的那个 link_open —— 行内链接不会嵌套，最近的一个就是它
		for (let i = idx - 1; i >= 0; i--) {
			if (tokens[i].type !== "link_open") continue;
			if (citationAt(tokens, i, env as MarkdownEnv)) return "</a></sup>";
			break;
		}
		return defaultLinkClose(tokens, idx, opts, env, self);
	};

	return md;
}

/** 不带公式的单例：拉到 katex 之前、以及不需要公式的地方用它 */
export const md = createChatMarkdown({ externalLinksInNewTab: true });

/** 渲染一段已经过 `buildCitations` 处理的 Markdown；`links` 缺省时与改动前一致 */
export function renderMarkdown(
	src: string,
	links?: Map<string, number>,
): string {
	return renderChatMarkdown(md, src, links);
}

/** 插件是 CJS 打包的，Node 的 ESM 和 Vite 拿到的形状不一样，取一次就固定下来 */
type KatexPlugin = (
	md: MarkdownIt,
	options?: Record<string, unknown>,
) => MarkdownIt;

function resolveKatexPlugin(mod: unknown): KatexPlugin {
	// 这包是 TS 编出来的 CJS（`exports.default = ...`）：打包器给的可能是函数本身、
	// `{ default: fn }`，也可能是 `{ default: { default: fn } }`，逐层剥到函数为止。
	let node: unknown = mod;
	for (let depth = 0; depth < 3; depth++) {
		if (typeof node === "function") return node as KatexPlugin;
		if (!node || typeof node !== "object" || !("default" in node)) break;
		node = (node as { default: unknown }).default;
	}
	throw new TypeError("@vscode/markdown-it-katex 导出的不是插件函数");
}

const mathInstances = new Map<string, Promise<MarkdownIt>>();

/**
 * 取带公式的实例（同一个 options 只建一次，两个助手共用）。
 *
 * 气泡先按纯 Markdown 渲染，等这段回答里真的出现 `$` 再升级 —— 拉包的这几百毫秒里
 * 公式就是原文，用户看到的和插件「等收尾 `$`」时一样，不会跳。
 */
export function loadChatMarkdownWithMath(
	options: ChatMarkdownOptions = {},
): Promise<MarkdownIt> {
	const key = options.externalLinksInNewTab ? "external" : "plain";
	let pending = mathInstances.get(key);
	if (!pending) {
		pending = createChatMarkdownWithMath(options);
		mathInstances.set(key, pending);
	}
	return pending;
}

/** 这段文字里有没有可能出现公式（`$` 是唯一入口，代码块里的多拉一次也无所谓） */
export function mayContainMath(src: string): boolean {
	return src.includes("$");
}

/**
 * 带上公式的版本：动态 import 插件（连带 katex），拉完再建实例。
 *
 * `strict: "ignore"` 只是关掉 KaTeX 的 console.warn。公式里混中文时它每个字warning一条，
 * 流式重渲染一秒能刷几十行，把真正的问题淹掉；渲染结果与默认值一致。
 */
export async function createChatMarkdownWithMath(
	options: ChatMarkdownOptions = {},
): Promise<MarkdownIt> {
	const md = createChatMarkdown(options);
	const plugin = resolveKatexPlugin(await import("@vscode/markdown-it-katex"));
	md.use(plugin, { throwOnError: false, strict: "ignore" });

	// 挡住金额误判（见 looksLikeMath）：不像公式的行内公式退回原文，不让它吞字
	const katexInline = md.renderer.rules.math_inline;
	md.renderer.rules.math_inline = (tokens, idx, opts, env, self) => {
		const content = tokens[idx].content;
		if (!looksLikeMath(content)) {
			return `$${md.utils.escapeHtml(content)}$`;
		}
		return katexInline
			? katexInline(tokens, idx, opts, env, self)
			: self.renderToken(tokens, idx, opts);
	};

	return md;
}

/** LaTeX 里常见的语法字符：有它们就大概率真是公式 */
const MATH_SYNTAX = /[\\^_{}=<>+\-*/|[\]]/;

/** 中日韩文字：`$5 到 $` 这种被凑成一对的，中间夹的就是它 */
const CJK = /[㐀-鿿豈-﫿]/;

/**
 * 一次行内公式「像不像公式」—— 专门用来挡住金额误判。
 *
 * 项目文章侧约定 `$...$` 就是行内公式（`astro.config.mjs` 的 `rehype-katex`），聊天里保持一致。
 * 于是金额文本会被凑成公式：`价格 $5 到 $ 10 不等` 里第一个 `$` 和第二个 `$` 配成一对，
 * 中间那句「5 到 」被 KaTeX 当数学体吃掉，「到」字直接从气泡里消失 —— 比原样显示更糟。
 *
 * 规则收得很窄，两条路子判为非公式：
 * 1. 一个 LaTeX 语法字符都没有，但含中文（`$能量$` 这类）；
 * 2. 一个语法字符都没有、以数字开头、且夹着英文单词（`$5 and $`）。
 *
 * 真正的公式都带语法字符（`$x + y$`、`$\alpha$`、`$能量 = 质量 \times c^2$`）或有上下标，
 * 不受影响；纯数字 `$5$` 渲染出来本来也是「5」，按原文显示反而更贴原意。
 */
function looksLikeMath(content: string): boolean {
	if (MATH_SYNTAX.test(content)) return true;
	if (CJK.test(content)) return false;
	if (/^\s*\d/.test(content) && /[A-Za-z]{2,}/.test(content)) return false;
	return true;
}

/** 一个字符算不算「词字符」—— 与插件判断 `$` 边界用的是同一套 */
function isWordChar(ch: string | undefined): boolean {
	return ch !== undefined && /[\w\d]/.test(ch);
}

function isWhitespace(ch: string | undefined): boolean {
	return ch !== undefined && /^\s$/.test(ch);
}

/** 单个 `$` 能不能当开头：前面不能贴着文字，也不能是 `$` 或转义 */
function canOpenInline(prev: string | undefined): boolean {
	return (
		prev !== "$" &&
		prev !== "\\" &&
		(prev === undefined || isWhitespace(prev) || !isWordChar(prev))
	);
}

/** 单个 `$` 能不能当结尾：后面不能贴着文字 */
function canCloseInline(next: string | undefined): boolean {
	return (
		next !== "$" &&
		(next === undefined || isWhitespace(next) || !isWordChar(next))
	);
}

/** `$$`：前不挨 `$`／转义，后紧跟 `$` 且再后面不是 `$`（`$$$` 之类不认） */
function isBlockDelim(
	prev: string | undefined,
	next: string | undefined,
	after: string | undefined,
): boolean {
	return prev !== "$" && prev !== "\\" && next === "$" && after !== "$";
}

/** 转义奇偶：`\$` 是字面量，`\\$` 不算转义 */
function isEscaped(src: string, at: number): boolean {
	let backslashes = 0;
	let p = at - 1;
	while (src[p] === "\\") {
		backslashes += 1;
		p -= 1;
	}
	return backslashes % 2 === 1;
}

/**
 * 标记出代码区域（围栏代码块 + 行内代码），公式扫描要绕开它们。
 *
 * 口径照 markdown-it 的 fence / code_inline 规则简化而来：围栏要同一种标记、不短于开头，
 * 行内代码按等长的反引号配对。只服务于「这一段要不要先按原文显示」，不必逐字等价。
 */
function codeMask(src: string): boolean[] {
	const mask = new Array<boolean>(src.length).fill(false);
	let fence: { marker: string; size: number; from: number } | null = null;
	let lineStart = 0;

	while (lineStart <= src.length) {
		const lineEnd = src.indexOf("\n", lineStart);
		const stop = lineEnd < 0 ? src.length : lineEnd;
		const line = src.slice(lineStart, stop);
		const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(line);

		if (fence) {
			if (
				fenceMatch &&
				fenceMatch[1][0] === fence.marker &&
				fenceMatch[1].length >= fence.size
			) {
				for (let i = fence.from; i < stop; i++) mask[i] = true;
				fence = null;
			} else {
				for (let i = lineStart; i < stop; i++) mask[i] = true;
			}
		} else if (fenceMatch) {
			fence = {
				marker: fenceMatch[1][0],
				size: fenceMatch[1].length,
				from: lineStart,
			};
			for (let i = lineStart; i < stop; i++) mask[i] = true;
		} else {
			let i = lineStart;
			while (i < stop) {
				if (line[i - lineStart] !== "`") {
					i += 1;
					continue;
				}
				let runEnd = i;
				while (runEnd < stop && src[runEnd] === "`") runEnd += 1;
				const run = runEnd - i;
				let close = runEnd;
				while (close < stop) {
					if (src[close] !== "`") {
						close += 1;
						continue;
					}
					let closeEnd = close;
					while (closeEnd < stop && src[closeEnd] === "`") closeEnd += 1;
					if (closeEnd - close === run) break;
					close = closeEnd;
				}
				if (close >= stop) {
					i = runEnd;
					continue;
				}
				const closeEnd = close + run;
				for (let k = i; k < closeEnd && k < mask.length; k++) mask[k] = true;
				i = closeEnd;
			}
		}

		if (lineEnd < 0) break;
		lineStart = lineEnd + 1;
	}

	return mask;
}

/**
 * 找出第一个没有收尾的公式定界符的位置（没有就返回 -1）。
 *
 * 判断口径照着插件的 `inlineMath` / `inlineMathBlock` 抄：一个 `$` 只有后面真的存在
 * 一个**能当结尾**的 `$` 才算公式开头；能开头但接不上结尾的（`价格 $5 到 $10 不等`
 * 里第一个 `$`）就当字面量放过去，后面的 `$` 重新当候选 —— 这样金额文本不会被误判成
 * 「未闭合公式」而被转义掉。
 *
 * 扫到的位置只用来决定「这一段要不要先按原文显示」，差一点点也只影响半截公式那一瞬。
 */
export function findUnclosedMath(src: string): number {
	const mask = codeMask(src);
	let i = 0;
	while (i < src.length) {
		if (mask[i] || src[i] !== "$") {
			i += 1;
			continue;
		}

		const prev = src[i - 1];
		if (src[i + 1] === "$") {
			if (!isBlockDelim(prev, src[i + 1], src[i + 2])) {
				i += 1;
				continue;
			}
			// 往后再找一个能闭合的 `$$`
			let j = i + 2;
			while (j < src.length) {
				if (!mask[j] && src[j] === "$" && !isEscaped(src, j)) {
					if (isBlockDelim(src[j - 1], src[j + 1], src[j + 2])) break;
				}
				j += 1;
			}
			if (j >= src.length) return i;
			i = j + 2;
			continue;
		}

		if (!canOpenInline(prev)) {
			i += 1;
			continue;
		}

		// 找第一个没被转义的 `$` 当结尾候选
		let j = i + 1;
		while (j < src.length) {
			if (!mask[j] && src[j] === "$" && !isEscaped(src, j)) break;
			j += 1;
		}
		if (j >= src.length) return i;
		if (!canCloseInline(src[j + 1])) {
			// 候选接不上：这个 `$` 当字面量，候选位置留给下一轮当开头再试
			i += 1;
			continue;
		}
		i = j + 1;
	}
	return -1;
}

/**
 * 把没收尾的定界符都转义掉，让 markdown-it 当字面量输出（转义后 `$` / `$$` 显示一模一样）。
 *
 * 转义一个可能露出下一个 —— 金额这类「开得了、收不了」的美元符号也会被逐个转义，
 * 渲染出来还是原来的 `$5`，所以循环到没有未闭合为止（上限只是防呆）。
 */
export function lockUnclosedMath(src: string): string {
	let out = src;
	for (let guard = 0; guard <= src.length; guard++) {
		const at = findUnclosedMath(out);
		if (at < 0) return out;
		const size = out[at + 1] === "$" ? 2 : 1;
		out = `${out.slice(0, at)}${"\\$".repeat(size)}${out.slice(at + size)}`;
	}
	return out;
}

/**
 * 气泡里的最终渲染入口：公式没写完就先按原文显示，写完整了再交给 KaTeX。
 *
 * `part.content` 是逐字追加的。`$$` 写了一半时插件会把「剩下的所有文字」当成公式体去编译：
 * 编译得过就变成一坨半截公式（`$$` 之后的正文会被吞进数学块），编译不过就是一片
 * `katex-error` 红字 —— 实测一条带块级公式的回答，105 帧里 13 帧红字、多帧正文被吞。
 *
 * 所以这里补一条上游降级：**只要还有没收尾的定界符，就整段按字面量渲染**。
 * 行内 `$x + y$` 本来就是这个行为（插件要等收尾 `$` 出现才认），块级跟着统一；
 * 定界符一补齐立刻变回公式，逐字显示的手感没变，只是中间不再闪红字或吞正文。
 *
 * 已闭合但 LaTeX 本身写错的公式不在此列：照样走 `katex-error`（`throwOnError: false`
 * 的既有行为），用户能一眼看到模型哪儿写崩了。
 *
 * `links` 是脚注表：给了就把 `[n](url)` 渲染成上标。
 */
export function renderChatMarkdown(
	instance: MarkdownIt,
	src: string,
	links?: Map<string, number>,
): string {
	const env: MarkdownEnv = { citationLinks: links };
	if (findUnclosedMath(src) < 0) return instance.render(src, env);
	return instance.render(lockUnclosedMath(src), env);
}
