import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	buildCitations,
	buildCitationsForTexts,
	domainOf,
	extractWebResults,
	normalizeUrl,
} from "../src/utils/citations.ts";

describe("normalizeUrl", () => {
	it("抹平协议 / 域名大小写与末尾斜杠", () => {
		assert.equal(
			normalizeUrl("HTTPS://Example.COM/Path/"),
			normalizeUrl("https://example.com/Path"),
		);
	});

	it("丢掉 utm_* 与追踪参数，保留有意义的查询参数", () => {
		assert.equal(
			normalizeUrl("https://example.com/a?utm_source=x&utm_medium=y&id=3"),
			normalizeUrl("https://example.com/a?id=3"),
		);
	});

	it("查询参数顺序不影响判定", () => {
		assert.equal(
			normalizeUrl("https://example.com/a?b=2&a=1"),
			normalizeUrl("https://example.com/a?a=1&b=2"),
		);
	});

	it("锚点不算差异", () => {
		assert.equal(
			normalizeUrl("https://example.com/a#section"),
			normalizeUrl("https://example.com/a"),
		);
	});

	it("http 与 https 不合并（可能是两个不同站点）", () => {
		assert.notEqual(
			normalizeUrl("http://example.com/a"),
			normalizeUrl("https://example.com/a"),
		);
	});

	it("不是绝对 URL 时按字面小写比", () => {
		assert.equal(normalizeUrl("/posts/Redis/"), "/posts/redis/");
	});
});

describe("domainOf", () => {
	it("去掉 www.，只留主机名", () => {
		assert.equal(domainOf("https://www.example.com/a/b?c=1"), "example.com");
	});

	it("认不出来就返回空串", () => {
		assert.equal(domainOf("[标题](https:/"), "");
	});
});

describe("extractWebResults", () => {
	it("从元宝搜索的 results 里取 url / title", () => {
		const content = JSON.stringify({
			results: [
				{ url: "https://example.com/a", title: "示例标题" },
				{ url: "https://example.com/b" },
			],
		});
		assert.deepEqual(extractWebResults(content), [
			{ url: "https://example.com/a", title: "示例标题" },
			{ url: "https://example.com/b", title: "" },
		]);
	});

	it("也认 releases / pages，坏 JSON 当空处理", () => {
		assert.equal(
			extractWebResults(
				JSON.stringify({ releases: [{ url: "https://x.dev", title: "x" }] }),
			).length,
			1,
		);
		assert.deepEqual(extractWebResults("{ 这不是 JSON"), []);
		assert.deepEqual(extractWebResults(undefined), []);
	});
});

describe("buildCitations 编号", () => {
	it("按首次出现顺序编号，正文里替换成 [n]", () => {
		const out = buildCitations(
			"先说 A[甲](https://a.example.com/x)，再说 B[乙](https://b.example.com/y)。",
		);
		assert.equal(
			out.markdown,
			"先说 A[1](https://a.example.com/x)，再说 B[2](https://b.example.com/y)。",
		);
		assert.deepEqual(
			out.sources.map((s) => [s.n, s.url, s.domain]),
			[
				[1, "https://a.example.com/x", "a.example.com"],
				[2, "https://b.example.com/y", "b.example.com"],
			],
		);
		assert.equal(out.next, 3);
	});

	it("同一 URL 复用编号，不重复列来源", () => {
		const out = buildCitations(
			"见[甲](https://a.example.com/x)，另见[甲的另一个说法](https://A.example.com/x/?utm_source=feed)。",
		);
		assert.equal(out.markdown.split("[1]").length - 1, 2);
		assert.equal(out.sources.length, 1);
		// 展示保留首次出现的原始 URL
		assert.equal(out.sources[0].url, "https://a.example.com/x");
	});

	it("站内相对链接与锚点不编号", () => {
		const md =
			"[站内](/posts/redis/) 和 [锚点](#install) 以及 [邮件](mailto:a@b.c)";
		const out = buildCitations(md);
		assert.equal(out.markdown, md);
		assert.deepEqual(out.sources, []);
	});

	it("围栏代码块里的 URL 不编号", () => {
		const md = [
			"看这个：",
			"```ts",
			'const u = "[文档](https://example.com/doc)";',
			"```",
			"以及 [真的外链](https://real.example.com/a)。",
		].join("\n");
		const out = buildCitations(md);
		assert.ok(out.markdown.includes('"[文档](https://example.com/doc)"'));
		assert.ok(out.markdown.includes("[1](https://real.example.com/a)"));
		assert.equal(out.sources.length, 1);
	});

	it("围栏结束前不做行内处理，围栏后的链接照常编号", () => {
		const md = [
			"~~~",
			"[在围栏里](https://in.example.com)",
			"~~~",
			"[外面](https://out.example.com)",
		].join("\n");
		const out = buildCitations(md);
		assert.ok(out.markdown.includes("[在围栏里](https://in.example.com)"));
		assert.ok(out.markdown.includes("[1](https://out.example.com)"));
	});

	it("行内代码里的 URL 不编号", () => {
		const out = buildCitations("写成 `[文档](https://example.com/doc)` 这样");
		assert.equal(out.markdown, "写成 `[文档](https://example.com/doc)` 这样");
		assert.deepEqual(out.sources, []);
	});

	it("图片语法的 URL 不算来源", () => {
		const out = buildCitations("![封面](https://cdn.example.com/a.png)");
		assert.equal(out.markdown, "![封面](https://cdn.example.com/a.png)");
		assert.deepEqual(out.sources, []);
	});

	it("转义方括号不误伤", () => {
		const out = buildCitations("\\[不是链接](https://example.com/a)");
		assert.deepEqual(out.sources, []);
		assert.equal(out.markdown, "\\[不是链接](https://example.com/a)");
	});

	it("裸 URL（linkify 出来的，没有 Markdown 链接语法）不编号", () => {
		const out = buildCitations("直接贴地址 https://example.com/a 了");
		assert.deepEqual(out.sources, []);
	});

	it("URL 里带括号时用尖括号包住，避免被截断", () => {
		const out = buildCitations(
			"[结果](https://en.wikipedia.org/wiki/Foo_(bar))",
		);
		assert.equal(
			out.markdown,
			"[1](<https://en.wikipedia.org/wiki/Foo_(bar)>)",
		);
		assert.equal(out.sources[0].url, "https://en.wikipedia.org/wiki/Foo_(bar)");
	});
});

describe("buildCitations 标题", () => {
	it("优先用同轮 web_search 的标题", () => {
		const out = buildCitations("[这条链接的文字](https://example.com/a)", {
			results: [{ url: "https://example.com/a/", title: "搜索结果的标题" }],
		});
		assert.equal(out.sources[0].title, "搜索结果的标题");
	});

	it("没有搜索结果时退回链接文字", () => {
		const out = buildCitations("[官方文档](https://example.com/a)");
		assert.equal(out.sources[0].title, "官方文档");
	});

	it("链接文字本身是 URL 时用域名兜底", () => {
		const out = buildCitations(
			"[https://example.com/a](https://example.com/a)",
		);
		assert.equal(out.sources[0].title, "example.com");
	});
});

describe("多段 text part", () => {
	it("编号跨段连续，来源合并去重", () => {
		const out = buildCitationsForTexts([
			"第一段 [甲](https://a.example.com/1)。",
			"工具调用之后 [乙](https://b.example.com/2)，再提一次[甲](https://A.example.com/1/)。",
		]);
		assert.equal(
			out.parts[0].markdown,
			"第一段 [1](https://a.example.com/1)。",
		);
		assert.equal(
			out.parts[1].markdown,
			"工具调用之后 [2](https://b.example.com/2)，再提一次[1](https://A.example.com/1/)。",
		);
		// 第二段没有新增来源
		assert.deepEqual(
			out.parts[0].sources.map((s) => s.n),
			[1],
		);
		assert.deepEqual(
			out.parts[1].sources.map((s) => s.n),
			[2],
		);
		assert.deepEqual(
			out.sources.map((s) => s.n),
			[1, 2],
		);
	});

	it("startAt 给出更大的起始编号时从它开始", () => {
		const out = buildCitations("[甲](https://a.example.com/1)", { startAt: 5 });
		assert.equal(out.markdown, "[5](https://a.example.com/1)");
	});

	it("空输入不产生任何东西", () => {
		const out = buildCitationsForTexts(["", ""]);
		assert.deepEqual(out.sources, []);
		assert.equal(out.parts[1].next, 1);
	});
});

describe("流式残缺输入", () => {
	const fragments = [
		"[标题](https:/",
		"[标题](",
		"[标题",
		"[",
		"![图片](https://cdn.example.com/a",
		"[标题](https://example.com/a",
		"[文档](https://example.com/a ",
		'[文档](https://example.com/a "标题',
		"`未闭合的行内代码 https://example.com",
		"```",
		"[标题](https://example.com/a",
	];

	for (const fragment of fragments) {
		it(`不抛异常：${JSON.stringify(fragment)}`, () => {
			const out = buildCitations(fragment);
			assert.equal(typeof out.markdown, "string");
			// 没闭合的链接语法原样留着，等下一帧再来处理
			assert.equal(out.sources.length, 0);
		});
	}

	it("链路中途补全后正常编号", () => {
		const partial = buildCitations("[标题](https://example.com/a");
		assert.equal(partial.sources.length, 0);
		const complete = buildCitations("[标题](https://example.com/a)");
		assert.equal(complete.sources.length, 1);
	});
});

describe("边界：裸 URL 与脚注长得像", () => {
	it("同一 URL 的裸写法不参与编号（linkify 出来的链接没有 Markdown 语法）", () => {
		const out = buildCitations(
			"见[报道](https://example.com/a)，另见 https://example.com/a 。",
		);
		assert.equal(out.sources.length, 1);
		// 裸 URL 原样留着，只有 Markdown 链接被换成 [1]
		assert.ok(out.markdown.includes("另见 https://example.com/a 。"));
	});
});
