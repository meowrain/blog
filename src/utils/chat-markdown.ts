/**
 * 聊天气泡里的 Markdown 渲染器（含来源脚注的上标规则）。
 *
 * 单独成模块的理由有两个：规则本身能跑单测（`link_open` / `link_close` 这对钩子
 * 容易写坏，出问题又只表现为「上标多了个闭合标签」这种视觉 bug），以及渲染逻辑
 * 不该散在 2000 行的组件里。纯字符串处理，不碰 DOM。
 *
 * 与 `link_open` 规则的交互（这是本文件最容易踩的地方）：
 * 1. 外链先统一补 `target="_blank" rel="noopener noreferrer"`；
 * 2. 命中的脚注再包一层 `<sup>`，并加 `md-cite` 类（样式见 markdown-extend.styl）；
 * 3. `link_open` 只能返回开标签，`</sup>` 得由 `link_close` 补 —— 所以后者要往回
 *    找配对的那个 `link_open`，再决定收不收 `sup`。行内链接不嵌套，最近的一个就是它。
 */

import MarkdownIt from "markdown-it";
import type Token from "markdown-it/lib/token.mjs";
import { normalizeUrl } from "./citations.ts";
import { wrapMarkdownTables } from "./markdown-table.ts";

/** 渲染时传进来的附加信息：脚注 href → 编号 */
export interface MarkdownEnv {
	/** `buildCitations` 的 `links`，键是正文里发出去的原始 href */
	citationLinks?: Map<string, number>;
}

export const md = new MarkdownIt({ breaks: true, linkify: true });
// 气泡里的表格也要 .table-wrap（文章侧由 rehype-table-wrap 负责，两边排版一致）
wrapMarkdownTables(md);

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

const defaultLinkOpen =
	md.renderer.rules.link_open ??
	((tokens, idx, options, _env, self) =>
		self.renderToken(tokens, idx, options));
md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
	const href = tokens[idx].attrGet("href") ?? "";
	// 正文里的外链一律新窗口打开（站内相对链接照旧）
	if (/^https?:\/\//i.test(href)) {
		tokens[idx].attrSet("target", "_blank");
		tokens[idx].attrSet("rel", "noopener noreferrer");
	}
	const n = citationAt(tokens, idx, env as MarkdownEnv);
	if (!n) return defaultLinkOpen(tokens, idx, options, env, self);
	// 脚注：`[n](url)` → `<sup><a class="md-cite">n</a></sup>`
	tokens[idx].attrJoin("class", "md-cite");
	return `<sup>${defaultLinkOpen(tokens, idx, options, env, self)}`;
};

const defaultLinkClose =
	md.renderer.rules.link_close ??
	((tokens, idx, options, _env, self) =>
		self.renderToken(tokens, idx, options));
md.renderer.rules.link_close = (tokens, idx, options, env, self) => {
	// 往回找配对的那个 link_open —— 行内链接不会嵌套，最近的一个就是它
	for (let i = idx - 1; i >= 0; i--) {
		if (tokens[i].type !== "link_open") continue;
		if (citationAt(tokens, i, env as MarkdownEnv)) return "</a></sup>";
		break;
	}
	return defaultLinkClose(tokens, idx, options, env, self);
};

/**
 * 渲染一段已经过 `buildCitations` 处理的 Markdown。
 *
 * `links` 缺省时行为与改动前一致（外链新窗口打开、没有上标）。
 */
export function renderMarkdown(
	src: string,
	links?: Map<string, number>,
): string {
	const env: MarkdownEnv = { citationLinks: links };
	return md.render(src, env);
}
