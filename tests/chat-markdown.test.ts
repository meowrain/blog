import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	citationAt,
	createChatMarkdown,
	createChatMarkdownWithMath,
	findUnclosedMath,
	loadChatMarkdownWithMath,
	lockUnclosedMath,
	mayContainMath,
	md,
	renderChatMarkdown,
	renderMarkdown,
} from "../src/utils/chat-markdown.ts";
import { buildCitationsForTexts } from "../src/utils/citations.ts";

// ── 公式 ──────────────────────────────────────────────────────────────

const mathMd = await createChatMarkdownWithMath({
	externalLinksInNewTab: true,
});
const render = (src: string): string => renderChatMarkdown(mathMd, src);

describe("按需加载", () => {
	it("只有出现 $ 才认为可能有公式", () => {
		assert.equal(mayContainMath("普通回答，没有公式"), false);
		assert.equal(mayContainMath("$x$"), true);
		assert.equal(mayContainMath("$$\nE=mc^2\n$$"), true);
	});

	it("纯 Markdown 实例不解析公式（拉到插件前的降级形态）", () => {
		const plain = createChatMarkdown();
		assert.doesNotMatch(renderChatMarkdown(plain, "$x + y$"), /class="katex"/);
	});

	it("同一个 options 只建一次实例", async () => {
		const a = await loadChatMarkdownWithMath({ externalLinksInNewTab: true });
		const b = await loadChatMarkdownWithMath({ externalLinksInNewTab: true });
		assert.equal(a, b);
	});
});

describe("findUnclosedMath", () => {
	it("闭合的行内公式不算未闭合", () => {
		assert.equal(findUnclosedMath("公式 $x + y$ 结束"), -1);
	});

	it("闭合的块级公式不算未闭合", () => {
		assert.equal(findUnclosedMath("$$\nE = mc^2\n$$"), -1);
	});

	it("指向没写完的行内公式位置", () => {
		assert.equal(findUnclosedMath("推导 $x +"), 3);
	});

	it("块级写法优先按 $$ 记（位置在开头的 $ 上）", () => {
		assert.equal(findUnclosedMath("$$\n\\int_0^1"), 0);
	});

	it("收得了尾的金额文本不会剩下未闭合", () => {
		assert.equal(findUnclosedMath("价格 $5 到 $10 不等"), 8);
		assert.equal(
			findUnclosedMath("价格 $5 到 $10 不等，公式 $x + y$ 结束"),
			-1,
		);
	});

	it("围栏代码块和行内代码里的 $ 不算公式", () => {
		assert.equal(findUnclosedMath("```sh\necho $PATH\n```"), -1);
		assert.equal(findUnclosedMath("标价 `$5` 与 `$10`"), -1);
	});

	it("转义的美元符号跳过", () => {
		assert.equal(findUnclosedMath("标价 \\$5 到 \\$10"), -1);
	});

	it("公式里混中文也算正常闭合", () => {
		assert.equal(findUnclosedMath("质能方程 $能量 = 质量 c^2$ 成立"), -1);
	});
});

describe("lockUnclosedMath", () => {
	it("没闭合的行内公式被转义成字面量", () => {
		const locked = lockUnclosedMath("推导 $x +");
		assert.equal(findUnclosedMath(locked), -1);
		assert.match(locked, /\\\$x \+/);
	});

	it("没闭合的块级公式两个美元一起转义", () => {
		const locked = lockUnclosedMath("$$\n\\int_0^1");
		assert.equal(locked.startsWith("\\$\\$"), true);
	});

	it("已闭合的内容原样返回", () => {
		const src = "公式 $x + y$ 与\n\n$$\nE=mc^2\n$$";
		assert.equal(lockUnclosedMath(src), src);
	});
});

describe("renderChatMarkdown", () => {
	it("行内公式渲染成 KaTeX", () => {
		const html = render("$x + y$");
		assert.match(html, /class="katex"/);
		assert.doesNotMatch(html, /katex-error/);
	});

	it("块级公式渲染成 KaTeX display", () => {
		const html = render("$$\n\\int_0^1 x^2 dx\n$$");
		assert.match(html, /katex-display/);
		assert.match(html, /katex-block/);
	});

	it("公式里的中文能渲染", () => {
		const html = render("$能量 = 质量 \\times c^2$");
		assert.match(html, /class="katex"/);
		assert.doesNotMatch(html, /katex-error/);
	});

	it("写错的公式不抛异常，退化成 katex-error 片段", () => {
		assert.doesNotThrow(() => render("$\\frac{1}{$"));
		const html = render("$(\\frac{1}{2$ 这句话还在");
		assert.match(html, /katex-error/);
		assert.match(html, /这句话还在/);
	});

	it("金额文本保持原文", () => {
		for (const src of [
			"价格 $5 到 $10 不等",
			"收入 $3.5 万",
			"优惠 $5-$10",
			"总价 $1,000 元，折扣后 $900",
			// 第二个 $ 后面跟空格时插件会把中间那句当公式体吃掉，这里必须挡住
			"价格 $5 到 $ 10 不等",
			"总计 $100 ，另有 $ 20 小费",
			"It costs $5 and $ 10 for pro",
		]) {
			assert.doesNotMatch(render(src), /katex/, `被误判成公式：${src}`);
		}
	});

	it("金额误判不会吞掉中间的字", () => {
		const text = (html: string): string =>
			html
				.replace(/<annotation[\s\S]*?<\/annotation>/g, "")
				.replace(/<[^>]+>/g, "");
		assert.match(text(render("价格 $5 到 $ 10 不等")), /到/);
	});

	it("带语法字符的公式不受金额规则影响", () => {
		for (const src of [
			"$x + y$",
			"$\\alpha$",
			"$能量 = 质量 \\times c^2$",
			"$a_i$",
		]) {
			assert.match(render(src), /class="katex"/, `被当成金额：${src}`);
		}
	});

	it("兜底不会改变金额文本的渲染结果", () => {
		for (const src of [
			"价格 $5 到 $10 不等",
			"收入 $3.5 万",
			"优惠 $5-$10",
			"US$5 到 US$8",
			"价格 $5 到 $ 10 不等",
			"先 $x$ 再 $y$",
			"代码 `$x` 之后 $a$",
		]) {
			assert.equal(render(src), mathMd.render(src), `被兜底改动了：${src}`);
		}
	});

	it("代码块里的 $ 不被解析", () => {
		const html = render("```js\nconst a = '$x$';\n```");
		assert.doesNotMatch(html, /class="katex"/);
		assert.match(html, /\$x\$/);
	});

	it("逐字追加时不会闪出 katex-error", () => {
		const full =
			"根据 $E = mc^2$ 可得。\n\n$$\n\\int_0^1 x^2 dx = \\frac{1}{3}\n$$\n";
		let acc = "";
		for (const ch of full) {
			acc += ch;
			assert.doesNotMatch(render(acc), /katex-error/, `片段：${acc}`);
		}
		assert.match(render(full), /katex-display/);
	});

	it("未闭合公式的逐字片段显示原文而不是报错", () => {
		const html = render("推导中 $$\n\\frac{1}{");
		assert.doesNotMatch(html, /katex-error/);
		assert.match(html, /\$\$/);
	});

	it("外链新窗口打开（/chat 的既有行为没丢）", () => {
		const html = render("[链接](https://example.com)");
		assert.match(html, /target="_blank"/);
		assert.match(html, /rel="noopener noreferrer"/);
	});

	it("站内相对链接不加 target", () => {
		assert.doesNotMatch(render("[文章](/posts/hello/)"), /target="_blank"/);
	});
});

// ── 表格 wrap ─────────────────────────────────────────────────────────

describe("表格 wrap", () => {
	it("气泡里的表格也包一层 .table-wrap", () => {
		const html = renderChatMarkdown(mathMd, "| a | b |\n|---|---|\n| 1 | 2 |");
		assert.match(html, /^<div class="table-wrap"><table>/);
		assert.match(html, /<\/table>\s*<\/div>$/);
	});

	it("脚注渲染路径同样带上 wrap", () => {
		const html = renderMarkdown("| a |\n|---|\n| 1 |");
		assert.match(html, /class="table-wrap"/);
	});
});

// ── 来源脚注 ──────────────────────────────────────────────────────────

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

	it("公式与脚注同处一段时都还在", () => {
		const cited = buildCitationsForTexts([
			"推导 $x + y$，见[报道](https://example.com/a)。",
		]);
		// ChatPanel 真正用的就是这个组合：公式实例 + 脚注表
		const html = renderChatMarkdown(
			mathMd,
			cited.parts[0].markdown,
			cited.links,
		);
		assert.match(html, /class="katex"/);
		assert.match(html, /class="md-cite">1<\/a><\/sup>/);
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
