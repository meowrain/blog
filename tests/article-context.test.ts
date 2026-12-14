import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	MAX_ARTICLE_CHARS,
	type TextNodeLike,
	collectArticleContext,
	flattenText,
} from "../src/utils/article-context.ts";

/**
 * 最小 DOM 结构替身：article-context.ts 只依赖 tagName / textContent / children / matches。
 * `matches` 认两种选择器就够：噪声选择器（按 class 名）和 `.markdown-content`（只读入口用）。
 */
type Fake = TextNodeLike & { children: Fake[] };

function el(
	tagName: string,
	children: Fake[] = [],
	textContent = children.length ? "" : "",
): Fake {
	const node: Fake = {
		tagName,
		get textContent(): string {
			return textContent || node.children.map((c) => c.textContent).join("");
		},
		children,
		matches: (selector: string) => {
			if (selector.includes("button")) return tagName.toLowerCase() === "button";
			if (selector.includes("svg")) return tagName.toLowerCase() === "svg";
			return false;
		},
	} as unknown as Fake;
	return node;
}

/** 带文本的叶子节点；`tagName` 为 button / svg 时模拟命中噪声选择器 */
function text(tagName: string, value: string): Fake {
	const tag = tagName.toLowerCase();
	return {
		tagName,
		textContent: value,
		children: [],
		matches: (selector: string) =>
			(selector.includes("button") && tag === "button") ||
			(selector.includes("svg") && tag === "svg"),
	};
}

function root(children: Fake[]): Fake {
	return el("div", children);
}

describe("flattenText", () => {
	it("折叠空白并跳过界面噪声（按钮 / 图标）", () => {
		const node = root([
			text("p", "  第一段\n 第二句 "),
			text("button", "复制代码"),
			text("svg", "icon"),
		]);
		// 末尾那段由 p 收尾补一个空行，trim 后消失；噪声一个字符都不进正文
		assert.equal(flattenText(node), "第一段 第二句");
	});

	it("代码块整段保留，不被拆成零散行", () => {
		const pre: Fake = {
			tagName: "pre",
			textContent: "int a = 1;\nint b = 2;",
			children: [text("code", "int a = 1;"), text("code", "int b = 2;")],
			matches: () => false,
		};
		assert.equal(flattenText(root([pre])), "int a = 1;\nint b = 2;");
	});
});

describe("collectArticleContext", () => {
	it("按标题切小节，首个标题之前的内容进「（开头）」", () => {
		const content = root([
			text("p", "开头的一段话"),
			text("h2", "第一节"),
			text("p", "第一节正文"),
			text("h2", "第二节"),
			text("p", "第二节正文"),
		]);
		const ctx = collectArticleContext(content, { slug: "a/b", title: "标题" });
		assert.ok(ctx);
		assert.equal(ctx.slug, "a/b");
		assert.equal(ctx.title, "标题");
		assert.deepEqual(
			ctx.sections.map((s) => [s.heading, s.level]),
			[
				["（开头）", 0],
				["第一节", 2],
				["第二节", 2],
			],
		);
		assert.match(ctx.text, /第一节\n第一节正文/);
	});

	it("没有正文（只有标题）时返回 null", () => {
		const content = root([text("h2", "空标题")]);
		assert.equal(collectArticleContext(content), null);
	});

	it("超过长度上限时截断", () => {
		const long = "字".repeat(MAX_ARTICLE_CHARS + 100);
		const ctx = collectArticleContext(root([text("p", long)]));
		assert.ok(ctx);
		assert.equal(ctx.text.length, MAX_ARTICLE_CHARS);
	});

	it("slug / title 缺省时给空串", () => {
		const ctx = collectArticleContext(root([text("p", "正文")]), {
			slug: null,
			title: undefined,
		});
		assert.ok(ctx);
		assert.equal(ctx.slug, "");
		assert.equal(ctx.title, "");
	});
});