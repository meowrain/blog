import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
	createChatMarkdown,
	renderChatMarkdown,
} from "../src/utils/chat-markdown.ts";
import {
	CODE_HIGHLIGHT_CACHE_LIMIT,
	CODE_HIGHLIGHT_MAX_CHARS,
	CODE_LANGUAGE_ALIASES,
	SUPPORTED_LANGUAGES,
	clearHighlightCache,
	codeBlockHtml,
	escapeCodeHtml,
	highlightCacheSize,
	isCacheableCode,
	normalizeCodeLang,
	readHighlightCache,
	writeHighlightCache,
} from "../src/utils/code-highlight.ts";

afterEach(() => {
	clearHighlightCache();
});

// ── 别名归一化 ────────────────────────────────────────────────────────

describe("normalizeCodeLang", () => {
	it("已经是 shiki 语言 id 就原样返回", () => {
		assert.equal(normalizeCodeLang("typescript"), "typescript");
		assert.equal(normalizeCodeLang("python"), "python");
		assert.equal(normalizeCodeLang("go"), "go");
	});

	it("常见短写归一到位", () => {
		assert.equal(normalizeCodeLang("js"), "javascript");
		assert.equal(normalizeCodeLang("ts"), "typescript");
		assert.equal(normalizeCodeLang("py"), "python");
		assert.equal(normalizeCodeLang("yml"), "yaml");
		assert.equal(normalizeCodeLang("md"), "markdown");
		assert.equal(normalizeCodeLang("golang"), "go");
		assert.equal(normalizeCodeLang("rs"), "rust");
		assert.equal(normalizeCodeLang("cs"), "csharp");
	});

	it("sh / zsh / shell 都落到 bash", () => {
		for (const alias of ["sh", "zsh", "shell", "shellscript"]) {
			assert.equal(normalizeCodeLang(alias), "bash");
		}
	});

	it("大小写、前导点、附加参数都不影响", () => {
		assert.equal(normalizeCodeLang("TS"), "typescript");
		assert.equal(normalizeCodeLang(".ts"), "typescript");
		assert.equal(normalizeCodeLang('ts title="a.ts"'), "typescript");
		assert.equal(normalizeCodeLang("typescript {1,3}"), "typescript");
	});

	it("未知语言返回 null（按纯文本显示）", () => {
		assert.equal(normalizeCodeLang("foobar"), null);
		assert.equal(normalizeCodeLang(""), null);
		assert.equal(normalizeCodeLang("   "), null);
		assert.equal(normalizeCodeLang(undefined), null);
		assert.equal(normalizeCodeLang(null), null);
	});

	it("别名表里的目标都是受支持的语言", () => {
		for (const target of Object.values(CODE_LANGUAGE_ALIASES)) {
			assert.ok(
				(SUPPORTED_LANGUAGES as readonly string[]).includes(target),
				`${target} 不在 SUPPORTED_LANGUAGES 里`,
			);
		}
	});

	it("别名表不含把语言映射到自己的项", () => {
		for (const [alias, target] of Object.entries(CODE_LANGUAGE_ALIASES)) {
			assert.notEqual(alias, target);
		}
	});
});

// ── 缓存 ──────────────────────────────────────────────────────────────

describe("高亮缓存", () => {
	it("写入后能读到", () => {
		writeHighlightCache("typescript", "const a = 1", "<pre>1</pre>");
		assert.equal(
			readHighlightCache("typescript", "const a = 1"),
			"<pre>1</pre>",
		);
	});

	it("语言不同就算未命中", () => {
		writeHighlightCache("typescript", "x", "<pre>ts</pre>");
		assert.equal(readHighlightCache("javascript", "x"), undefined);
	});

	it("没写过就是 undefined（与缓存了空串区分开）", () => {
		assert.equal(readHighlightCache("go", "package main"), undefined);
		writeHighlightCache("go", "package main", "");
		assert.equal(readHighlightCache("go", "package main"), "");
	});

	it("超过上限按插入顺序淘汰最早的一条", () => {
		for (let i = 0; i < CODE_HIGHLIGHT_CACHE_LIMIT; i++) {
			writeHighlightCache(
				"typescript",
				`const v${i} = ${i}`,
				`<pre>${i}</pre>`,
			);
		}
		assert.equal(highlightCacheSize(), CODE_HIGHLIGHT_CACHE_LIMIT);
		writeHighlightCache("typescript", "const overflow = 1", "<pre>o</pre>");
		assert.equal(highlightCacheSize(), CODE_HIGHLIGHT_CACHE_LIMIT);
		// 最早那条被挤出去，最新那条在
		assert.equal(readHighlightCache("typescript", "const v0 = 0"), undefined);
		assert.equal(
			readHighlightCache("typescript", "const overflow = 1"),
			"<pre>o</pre>",
		);
	});

	it("重复写同一条会刷新顺序，不会被自己挤掉", () => {
		for (let i = 0; i < CODE_HIGHLIGHT_CACHE_LIMIT; i++) {
			writeHighlightCache(
				"typescript",
				`const v${i} = ${i}`,
				`<pre>${i}</pre>`,
			);
		}
		// 把最早那条重写一遍，它应该活到下一轮淘汰之后
		writeHighlightCache("typescript", "const v0 = 0", "<pre>again</pre>");
		writeHighlightCache("typescript", "const overflow = 1", "<pre>o</pre>");
		assert.equal(
			readHighlightCache("typescript", "const v0 = 0"),
			"<pre>again</pre>",
		);
		assert.equal(readHighlightCache("typescript", "const v1 = 1"), undefined);
	});

	it("超长代码不进缓存", () => {
		assert.equal(isCacheableCode("x".repeat(CODE_HIGHLIGHT_MAX_CHARS)), true);
		assert.equal(
			isCacheableCode("x".repeat(CODE_HIGHLIGHT_MAX_CHARS + 1)),
			false,
		);
	});
});

// ── HTML 转义与外壳 ───────────────────────────────────────────────────

describe("escapeCodeHtml", () => {
	it("标签、引号、& 都被转义", () => {
		assert.equal(
			escapeCodeHtml(`<div class="a">'&'</div>`),
			"&lt;div class=&quot;a&quot;&gt;&#39;&amp;&#39;&lt;/div&gt;",
		);
	});

	it("纯文本原样返回", () => {
		assert.equal(escapeCodeHtml("const a = 1;"), "const a = 1;");
	});
});

describe("codeBlockHtml", () => {
	it("有语言时给标签，没语言就留空位给按钮", () => {
		const withLang = codeBlockHtml({
			lang: "ts",
			code: "a",
			highlighted: null,
		});
		assert.match(withLang, /<span class="md-code-lang">ts<\/span>/);
		const noLang = codeBlockHtml({ lang: "", code: "a", highlighted: null });
		assert.doesNotMatch(noLang, /md-code-lang/);
		assert.match(noLang, /md-code-copy/);
	});

	it("没有高亮时按纯文本输出并转义", () => {
		const html = codeBlockHtml({
			lang: "html",
			code: '<img src="a.png">',
			highlighted: null,
		});
		assert.match(html, /<pre class="md-code-plain"><code>/);
		assert.match(html, /&lt;img src=&quot;a.png&quot;&gt;/);
		assert.doesNotMatch(html, /<img/);
	});

	it("有高亮时原样嵌入，不再套 code 标签", () => {
		const html = codeBlockHtml({
			lang: "ts",
			code: "const a = 1",
			highlighted:
				'<pre class="shiki"><code><span class="line">…</span></code></pre>',
		});
		assert.match(html, /<pre class="shiki">/);
		assert.doesNotMatch(html, /md-code-plain/);
	});

	it("语言标签本身也转义（防止 info 里塞标签）", () => {
		const html = codeBlockHtml({ lang: "<b>x", code: "a", highlighted: null });
		assert.match(html, /&lt;b&gt;x/);
		assert.doesNotMatch(html, /<b>x/);
	});

	it("复制按钮是内联 svg，带复制与对勾两份图标", () => {
		const html = codeBlockHtml({ lang: "ts", code: "a", highlighted: null });
		assert.match(html, /md-code-icon-copy/);
		assert.match(html, /md-code-icon-done/);
		assert.match(html, /aria-label="复制代码"/);
	});
});

// ── 接进 markdown-it 的 fence ────────────────────────────────────────

describe("createChatMarkdown 的代码块", () => {
	it("不传 highlightCode 时保持 markdown-it 默认输出", () => {
		const md = createChatMarkdown();
		const html = renderChatMarkdown(md, "```ts\nconst a = 1;\n```");
		assert.match(html, /<pre><code class="language-ts">/);
		assert.doesNotMatch(html, /md-code/);
	});

	it("传了回调就把代码块换成带标签和按钮的外壳", () => {
		const md = createChatMarkdown({
			highlightCode: () => '<pre class="shiki">colored</pre>',
		});
		const html = renderChatMarkdown(md, "```ts\nconst a = 1;\n```");
		assert.match(html, /class="md-code"/);
		assert.match(html, /<span class="md-code-lang">ts<\/span>/);
		assert.match(html, /colored/);
	});

	it("回调返回 null 时退回纯文本，语言位与按钮都还在", () => {
		const md = createChatMarkdown({ highlightCode: () => null });
		const html = renderChatMarkdown(md, "```foobar\n<div>x</div>\n```");
		assert.match(html, /md-code-plain/);
		assert.match(html, /<span class="md-code-lang">foobar<\/span>/);
		assert.match(html, /md-code-copy/);
		assert.match(html, /&lt;div&gt;x&lt;\/div&gt;/);
	});

	it("未知语言不调回调（交给纯文本）", () => {
		const calls: string[] = [];
		const md = createChatMarkdown({
			highlightCode: (_code, lang) => {
				calls.push(lang);
				return null;
			},
		});
		renderChatMarkdown(md, "```foobar\nx\n```");
		assert.deepEqual(calls, []);
	});

	it("没有语言标记的 fence 不调回调，也不显示标签", () => {
		const calls: string[] = [];
		const md = createChatMarkdown({
			highlightCode: (_code, lang) => {
				calls.push(lang);
				return null;
			},
		});
		const html = renderChatMarkdown(md, "```\nplain\n```");
		assert.deepEqual(calls, []);
		assert.doesNotMatch(html, /md-code-lang/);
		assert.match(html, /md-code-copy/);
	});

	it("别名会被归一后再交给回调", () => {
		const seen: Array<[string, string]> = [];
		const md = createChatMarkdown({
			highlightCode: (code, lang) => {
				seen.push([code, lang]);
				return null;
			},
		});
		renderChatMarkdown(md, "```py\nprint(1)\n```");
		assert.deepEqual(seen, [["print(1)", "python"]]);
	});

	it("回调收到的代码不带围栏那一个收尾换行", () => {
		let got = "";
		const md = createChatMarkdown({
			highlightCode: (code) => {
				got = code;
				return null;
			},
		});
		renderChatMarkdown(md, "```ts\nconst a = 1;\n```");
		assert.equal(got, "const a = 1;");
	});

	it("流式时分半截 fence 也不抛错", () => {
		const md = createChatMarkdown({ highlightCode: () => null });
		const partial = "看这段：\n\n```ts\nconst a = 1;";
		const html = renderChatMarkdown(md, partial);
		assert.match(html, /md-code-plain/);
		assert.match(html, /const a = 1;/);
	});

	it("带公式的实例照样接管代码块", async () => {
		const { createChatMarkdownWithMath } = await import(
			"../src/utils/chat-markdown.ts"
		);
		const md = await createChatMarkdownWithMath({
			highlightCode: () => '<pre class="shiki">c</pre>',
		});
		const html = renderChatMarkdown(
			md,
			"公式 $x + y$\n\n```ts\nconst a = 1;\n```",
		);
		assert.match(html, /class="katex"/);
		assert.match(html, /class="shiki"/);
	});
});
