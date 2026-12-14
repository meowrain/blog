/**
 * 从当前文章页的 DOM 里抽出「正文 + 按标题切好的小节」，随聊天请求一起递给后端。
 *
 * 为什么在前端做：正文只存在于浏览器里。服务端拿不到渲染后的文章，`read_article`
 * 工具也只能靠前端把文本递上来（见 `agents/find/_tools.ts` 的 readArticle）。
 *
 * 这里刻意只依赖极小的结构接口（`TextNodeLike`），而不是 `Element`：这样纯逻辑能被
 * `node --test` 直接加载，不用为一条抽取规则搭一个 DOM 环境。真实的 `Element`
 * 在结构上满足这个接口，`collectArticleContext(document.querySelector(...))` 直接可用。
 */

/** 一篇文章按标题切出来的小节 */
export type ArticleSection = {
	heading: string;
	level: number;
	text: string;
};

/** 递给后端（以及 `read_article` 工具）的文章上下文 */
export type ArticleContext = {
	slug: string;
	title: string;
	text: string;
	sections: ArticleSection[];
};

/** 请求体保护：超过这个长度就截断（后端还会再截一次） */
export const MAX_ARTICLE_CHARS = 60_000;

/**
 * 只要求 DOM 节点里我们真正用到的那几样。
 * `matches` 可省：测试里的假节点不需要选择器匹配。
 */
export interface TextNodeLike {
	tagName: string;
	textContent: string | null;
	children: ArrayLike<TextNodeLike>;
	matches?: (selector: string) => boolean;
}

/** 界面噪声：复制按钮、图标、表达式的装饰元素，都不该进正文 */
const NOISE_SELECTOR =
	"button, svg, .copy-btn, .not-prose, [data-expressive-code-copy]";

/**
 * 逐块取文本：块之间补换行，代码块整段保留，界面噪声跳过。
 *
 * 代码块单独处理是因为 `pre` 里的 `textContent` 就是整段代码，再按子节点递归会被
 * 行号 / 高亮 span 拆得七零八落。其余叶子节点做空白折叠，段落级元素后面补一个空行。
 */
export function flattenText(el: TextNodeLike): string {
	const lines: string[] = [];
	const visit = (node: TextNodeLike) => {
		if (node.matches?.(NOISE_SELECTOR)) return;
		const tag = node.tagName.toLowerCase();
		if (tag === "pre") {
			const code = (node.textContent ?? "").trim();
			if (code) lines.push(code);
			return;
		}
		if (!node.children.length) {
			const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
			if (text) lines.push(text);
			return;
		}
		for (const child of Array.from(node.children)) visit(child);
		if (/^(p|li|blockquote|figcaption|dd|dt)$/.test(tag)) lines.push("");
	};
	visit(el);
	return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * 把文章主体的各个子节点按标题切成小节。
 *
 * 首个标题之前的内容放进「（开头）」；一个标题下面没有正文也先收集，
 * 最后统一过滤掉空小节 —— 否则目录里的空标题会把正文切成一段段空白。
 */
export function collectArticleContext(
	content: TextNodeLike,
	meta: { slug?: string | null; title?: string | null } = {},
): ArticleContext | null {
	const sections: ArticleSection[] = [];
	let current: ArticleSection | null = null;
	for (const node of Array.from(content.children)) {
		const heading = /^h([1-6])$/.exec(node.tagName.toLowerCase());
		if (heading) {
			current = {
				heading: (node.textContent ?? "").trim().slice(0, 120),
				level: Number(heading[1]),
				text: "",
			};
			sections.push(current);
			continue;
		}
		const text = flattenText(node);
		if (!text) continue;
		if (!current) {
			current = { heading: "（开头）", level: 0, text: "" };
			sections.push(current);
		}
		current.text = current.text ? `${current.text}\n${text}` : text;
	}

	const usable = sections.filter((section) => section.text.trim());
	if (!usable.length) return null;
	const text = usable
		.map((section) =>
			section.level ? `${section.heading}\n${section.text}` : section.text,
		)
		.join("\n\n");
	return {
		slug: (meta.slug ?? "").trim(),
		title: (meta.title ?? "").trim(),
		text:
			text.length > MAX_ARTICLE_CHARS ? text.slice(0, MAX_ARTICLE_CHARS) : text,
		sections: usable,
	};
}

/**
 * 读当前页面的文章。不在文章页（没有 `.markdown-content`）返回 null。
 *
 * `#post-container` 上挂着 `data-post-slug` / `data-post-title`，是 Layout 渲染时
 * 写进去的；容器或属性缺失都不影响正文抽取，只是 slug / title 为空。
 */
export function readArticleContext(): ArticleContext | null {
	if (typeof document === "undefined") return null;
	const content = document.querySelector(".markdown-content");
	if (!content) return null;
	const container = document.querySelector("#post-container");
	return collectArticleContext(content, {
		slug: container?.getAttribute("data-post-slug"),
		title: container?.getAttribute("data-post-title"),
	});
}