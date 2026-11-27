import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { citationAt, md, renderMarkdown } from "../src/utils/chat-markdown.ts";
import { buildCitationsForTexts } from "../src/utils/citations.ts";

const cite = (
	markdown: string,
	results: { url?: string; title?: string }[] = [],
) => {
	const cited = buildCitationsForTexts([markdown], results);
	return { html: renderMarkdown(cited.parts[0].markdown, cited.links), cited };
};

describe("脚注上标渲染", () => {
	it('[1](url) → <sup><a class="md-cite">1</a></sup>', () => {
		const { html } = cite("见[报道](https://example.com/a)。");
		assert.ok(
			html.includes(
				'见<sup><a href="https://example.com/a" target="_blank" rel="noopener noreferrer" class="md-cite">1</a></sup>。',
			),
			html,
		);
	});

	it("上标与 link_open 的 _blank 规则共存，不重复加属性", () => {
		const { html } = cite("见[报道](https://example.com/a)。");
		assert.equal(html.split("target=").length - 1, 1);
		assert.equal(html.split("rel=").length - 1, 1);
	});

	it("站内链接不进 sup，也不加 target", () => {
		const { html } = cite("看[笔记](/posts/redis/)。");
		assert.ok(html.includes('<a href="/posts/redis/">笔记</a>'));
		assert.ok(!html.includes("sup"));
	});

	it("同一条消息多段：编号各自正确、互不串味", () => {
		const cited = buildCitationsForTexts([
			"先看[甲](https://a.example.com/1)。",
			"工具之后看[乙](https://b.example.com/2)。",
		]);
		const htmls = cited.parts.map((p) =>
			renderMarkdown(p.markdown, cited.links),
		);
		assert.match(htmls[0], /class="md-cite">1<\/a><\/sup>/);
		assert.match(htmls[1], /class="md-cite">2<\/a><\/sup>/);
	});

	it("正文里同一 URL 的裸写法不被误判成脚注", () => {
		const { html } = cite(
			"见[报道](https://example.com/a)，另见 https://example.com/a 。",
		);
		// 只有一处上标，裸 URL 仍是普通链接
		assert.equal(html.split("md-cite").length - 1, 1);
		assert.ok(
			html.includes(
				'<a href="https://example.com/a" target="_blank" rel="noopener noreferrer">https://example.com/a</a>',
			),
		);
	});

	it("图片与行内代码里的 [1] 不带上标", () => {
		const { html } = cite(
			"![封面](https://cdn.example.com/a.png) 和 `[1](https://x.dev)`",
		);
		assert.ok(!html.includes("sup"));
	});

	it("没有 citationLinks 时与改动前一致", () => {
		const html = renderMarkdown(
			"[外链](https://example.com/a) 和 [站内](/posts/x/)",
		);
		assert.ok(html.includes('target="_blank"'));
		assert.ok(!html.includes("sup"));
		assert.ok(!html.includes("md-cite"));
	});
});

describe("citationAt", () => {
	it("文字是编号且 href 命中才认，别的一律不认", () => {
		const links = new Map<string, number>([
			["https://example.com/a", 1],
			["https://example.com/b", 2],
		]);
		const env = { citationLinks: links };

		const hit =
			md.parseInline("[1](https://example.com/a)", {})[0].children ?? [];
		assert.equal(citationAt(hit, 0, env), 1);

		// 链接文字不是编号：认不出来
		const mismatch =
			md.parseInline("[报道](https://example.com/a)", {})[0].children ?? [];
		assert.equal(citationAt(mismatch, 0, env), undefined);

		// 文字是编号但不是这条链接的编号：也不认
		const wrongNumber =
			md.parseInline("[2](https://example.com/a)", {})[0].children ?? [];
		assert.equal(citationAt(wrongNumber, 0, env), undefined);

		// href 不在表里
		const missing =
			md.parseInline("[1](https://elsewhere.dev/x)", {})[0].children ?? [];
		assert.equal(citationAt(missing, 0, env), undefined);
	});

	it("不是 link_open 时直接返回 undefined", () => {
		const tokens =
			md.parseInline("[1](https://example.com/a)", {})[0].children ?? [];
		const env = { citationLinks: new Map([["https://example.com/a", 1]]) };
		assert.equal(citationAt(tokens, 1, env), undefined);
	});
});
