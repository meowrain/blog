import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	CHAT_TOOL_LABELS,
	type ExportTurn,
	UNTITLED_CONVERSATION,
	absoluteUrl,
	absolutizeLinks,
	buildExportFileName,
	buildMarkdown,
	buildShareCardUrl,
	buildToolLine,
	collectToolTags,
	firstQuestionSentence,
	hasExportableContent,
	sanitizeExportTitle,
} from "../src/utils/chat-export.ts";

const ORIGIN = "https://blog.meowrain.cn";
const AT = new Date("2026-11-26T12:00:00.000Z");

const meta = { title: "Redis 集群怎么选", exportedAt: AT, origin: ORIGIN };

const turns: ExportTurn[] = [
	{ role: "user", content: "站内有没有讲 Redis 的文章？", images: 0 },
	{
		role: "assistant",
		parts: [
			{
				kind: "tool",
				name: "search",
				args: JSON.stringify({ query: "Redis", mode: "keyword" }),
				status: "done",
				summary: "「Redis」命中 3 篇",
			},
			{
				kind: "text",
				content:
					"有，先看 [这篇](/posts/redis-cluster/)；顺手记一下 `/not-a-link`。",
			},
		],
	},
];

describe("sanitizeExportTitle", () => {
	it("Windows 不允许的字符全部被替换掉", () => {
		const safe = sanitizeExportTitle('a/b\\c:d*e?f"g<h>i|j');
		for (const ch of ["/", "\\", ":", "*", "?", '"', "<", ">", "|"]) {
			assert.equal(safe.includes(ch), false, `${ch} 还在标题里`);
		}
		assert.equal(safe, "a b c d e f g h i j");
	});

	it("空标题回落成「未命名对话」", () => {
		assert.equal(sanitizeExportTitle(""), UNTITLED_CONVERSATION);
		assert.equal(sanitizeExportTitle("   "), UNTITLED_CONVERSATION);
		// 全是非法字符也算空
		assert.equal(sanitizeExportTitle("///"), UNTITLED_CONVERSATION);
	});

	it("去掉结尾的点与空格、去掉开头的点（Windows 会静默吃掉 / 当成隐藏文件）", () => {
		assert.equal(sanitizeExportTitle("  ..标题. .  "), "标题");
	});

	it("超长标题按码点截断，不切坏 emoji", () => {
		const safe = sanitizeExportTitle("🙂".repeat(80));
		assert.equal(Array.from(safe).length, 60);
		assert.equal(safe.includes("\uFFFD"), false);
	});
});

describe("buildExportFileName", () => {
	it("文件名是 {标题}-{YYYY-MM-DD}.md", () => {
		assert.equal(
			buildExportFileName("Redis 集群怎么选", new Date(2026, 10, 26)),
			"Redis 集群怎么选-2026-11-26.md",
		);
	});

	it("日期用本地时区，不是 UTC", () => {
		// 本地 1 月 1 日 00:30 —— 换成 UTC 可能还是去年
		const local = new Date(2027, 0, 1, 0, 30);
		assert.equal(buildExportFileName("x", local), "x-2027-01-01.md");
	});

	it("空标题也能拿到一个合法文件名", () => {
		assert.equal(
			buildExportFileName("", new Date(2026, 10, 26)),
			`${UNTITLED_CONVERSATION}-2026-11-26.md`,
		);
	});
});

describe("absoluteUrl / absolutizeLinks", () => {
	it("站内路径补成 origin + 路径", () => {
		assert.equal(absoluteUrl("/posts/x/", ORIGIN), `${ORIGIN}/posts/x/`);
	});

	it("已有协议、锚点、协议相对链接各按各的规则", () => {
		assert.equal(absoluteUrl("https://a.com/x", ORIGIN), "https://a.com/x");
		assert.equal(absoluteUrl("mailto:a@b.c", ORIGIN), "mailto:a@b.c");
		assert.equal(absoluteUrl("#toc", ORIGIN), "#toc");
		assert.equal(
			absoluteUrl("//cdn.a.com/x.png", ORIGIN),
			`${ORIGIN}//cdn.a.com/x.png`,
		);
	});

	it("origin 末尾的斜杠不会拼出双斜杠", () => {
		assert.equal(absoluteUrl("/chat/", `${ORIGIN}/`), `${ORIGIN}/chat/`);
	});

	it("正文里的 Markdown 站内链接被补全，外链与相对文件名不动", () => {
		const out = absolutizeLinks(
			"看 [A](/posts/a/) 和 [B](https://b.com) 以及 [C](./c.md)",
			ORIGIN,
		);
		assert.ok(out.includes(`[A](${ORIGIN}/posts/a/)`));
		assert.ok(out.includes("[B](https://b.com)"));
		assert.ok(out.includes("[C](./c.md)"));
	});

	it("反引号里的路径不是链接，不该被改", () => {
		const out = absolutizeLinks("路径是 `/posts/x/`", ORIGIN);
		assert.equal(out, "路径是 `/posts/x/`");
	});
});

describe("buildToolLine", () => {
	it("工具片段只有一行引用块，不含原始 JSON", () => {
		const line = buildToolLine({
			kind: "tool",
			name: "web_search",
			args: JSON.stringify({ query: "Redis 集群" }),
			status: "done",
			summary: "联网搜「Redis 集群」命中 5 条",
		});
		assert.equal(line, "> 🔧 联网搜索「Redis 集群」· 命中 5 条");
		assert.equal(line.includes("{"), false);
	});

	it("没有 summary 时退回参数里的关键词", () => {
		assert.equal(
			buildToolLine({
				kind: "tool",
				name: "search",
				args: JSON.stringify({ query: "CAP" }),
			}),
			"> 🔧 站内找文章「CAP」",
		);
	});

	it("参数不是 JSON 也不会抛错，只留工具名", () => {
		assert.equal(
			buildToolLine({ kind: "tool", name: "web_search", args: "not json" }),
			"> 🔧 联网搜索 · 已调用",
		);
	});

	it("失败的调用写明没成功，带上关键词", () => {
		assert.equal(
			buildToolLine({
				kind: "tool",
				name: "web_search",
				args: JSON.stringify({ query: "x" }),
				status: "error",
				summary: "联网搜索失败：超时",
			}),
			"> 🔧 联网搜索「x」· 这次没成功",
		);
	});

	it("未知工具名照原样显示，不写成 undefined", () => {
		assert.equal(
			buildToolLine({ kind: "tool", name: "some_new_tool" }),
			"> 🔧 some_new_tool · 已调用",
		);
	});
});

describe("buildMarkdown", () => {
	const md = buildMarkdown(turns, meta);

	it("frontmatter 带 title / exported / source", () => {
		assert.ok(
			md.startsWith(
				'---\ntitle: "Redis 集群怎么选"\nexported: 2026-11-26T12:00:00.000Z\n',
			),
		);
		assert.ok(md.includes(`source: ${ORIGIN}/chat/`));
	});

	it("每轮一个二级标题：我 / AI 助手", () => {
		assert.ok(md.includes("## 我\n\n站内有没有讲 Redis 的文章？"));
		assert.ok(md.includes("## AI 助手"));
	});

	it("工具片段是引用块，且不含返回内容里的 JSON 字段", () => {
		assert.ok(md.includes("> 🔧 站内找文章「Redis」· 命中 3 篇"));
		assert.equal(md.includes("keyword"), false);
	});

	it("站内相对链接补成绝对 URL", () => {
		assert.ok(md.includes(`[这篇](${ORIGIN}/posts/redis-cluster/)`));
	});

	it("标题里的引号会被转义，frontmatter 不会被撑破", () => {
		const out = buildMarkdown([], {
			title: 'a "b" c',
			exportedAt: AT,
			origin: ORIGIN,
		});
		assert.ok(out.includes('title: "a \\"b\\" c"'));
		// frontmatter 只有开头那三行分隔符 + 内容，加上正文里没有别的 ---
		assert.equal(out.split("\n---\n").length, 2);
	});

	it("空会话也能导出一份合法空壳", () => {
		const out = buildMarkdown([], {
			title: "",
			exportedAt: AT,
			origin: ORIGIN,
		});
		assert.ok(out.includes(`# ${UNTITLED_CONVERSATION}`));
		assert.ok(out.endsWith("\n"));
		assert.equal(out.includes("undefined"), false);
	});

	it("多段 text part 按顺序拼接，中间隔空行", () => {
		const out = buildMarkdown(
			[
				{
					role: "assistant",
					parts: [
						{ kind: "text", content: "第一段" },
						{ kind: "text", content: "第二段" },
					],
				},
			],
			meta,
		);
		assert.ok(out.includes("第一段\n\n第二段"));
	});

	it("data: URL 图片不内联，只记张数", () => {
		const out = buildMarkdown(
			[
				{
					role: "user",
					content: "看图",
					images: 2,
				},
				{
					role: "user",
					content: "![图](data:image/jpeg;base64,AAAA)",
				},
			],
			meta,
		);
		assert.ok(out.includes("（含 2 张图片，未导出）"));
		assert.ok(out.includes("（含 1 张图片，未导出）"));
		assert.equal(out.includes("base64"), false);
	});

	it("外链图片保留原样（那只是一行 URL）", () => {
		const out = buildMarkdown(
			[{ role: "user", content: "![图](https://cdn.a.com/x.png)" }],
			meta,
		);
		assert.ok(out.includes("![图](https://cdn.a.com/x.png)"));
		assert.equal(out.includes("未导出"), false);
	});

	it("只有图没文字时不留空小节", () => {
		const out = buildMarkdown([{ role: "user", content: "", images: 1 }], meta);
		assert.ok(out.includes("## 我\n\n（含 1 张图片，未导出）"));
	});

	it("assistant 一个片段都没有时给一行占位", () => {
		const out = buildMarkdown([{ role: "assistant", parts: [] }], meta);
		assert.ok(out.includes("（这一轮没有文字）"));
	});
});

describe("firstQuestionSentence", () => {
	it("取第一问的第一句", () => {
		assert.equal(
			firstQuestionSentence([
				{ role: "user", content: "Redis 集群怎么选？顺便说说哨兵。" },
			]),
			"Redis 集群怎么选",
		);
	});

	it("跳过空白的用户轮次", () => {
		assert.equal(
			firstQuestionSentence([
				{ role: "user", content: "   " },
				{ role: "user", content: "第二问" },
			]),
			"第二问",
		);
	});

	it("没有用户消息时返回空串", () => {
		assert.equal(firstQuestionSentence([]), "");
		assert.equal(firstQuestionSentence([{ role: "assistant", parts: [] }]), "");
	});

	it("超长句子按码点截断", () => {
		const out = firstQuestionSentence(
			[{ role: "user", content: "字".repeat(120) }],
			10,
		);
		assert.equal(Array.from(out).length, 11); // 10 个字 + 省略号
	});
});

describe("collectToolTags", () => {
	it("去重并保持出现顺序，失败的调用不算", () => {
		assert.deepEqual(
			collectToolTags([
				{
					role: "assistant",
					parts: [
						{ kind: "tool", name: "web_search" },
						{ kind: "tool", name: "search" },
						{ kind: "tool", name: "web_search" },
						{ kind: "tool", name: "radio_play", status: "error" },
					],
				},
			]),
			["联网搜索", "站内找文章"],
		);
	});

	it("最多 4 个", () => {
		const out = collectToolTags([
			{
				role: "assistant",
				parts: Object.keys(CHAT_TOOL_LABELS).map((name) => ({
					kind: "tool" as const,
					name,
				})),
			},
		]);
		assert.equal(out.length, 4);
	});
});

describe("hasExportableContent", () => {
	it("空壳会话不算有内容", () => {
		assert.equal(hasExportableContent([]), false);
		assert.equal(
			hasExportableContent([{ role: "assistant", parts: [] }]),
			false,
		);
	});

	it("有文字、有图、有工具调用都算", () => {
		assert.equal(hasExportableContent([{ role: "user", content: "hi" }]), true);
		assert.equal(
			hasExportableContent([{ role: "user", content: "", images: 1 }]),
			true,
		);
		assert.equal(
			hasExportableContent([
				{ role: "assistant", parts: [{ kind: "tool", name: "search" }] },
			]),
			true,
		);
	});
});

describe("buildShareCardUrl", () => {
	it("不带 type，落回文章卡（传 chat 会被云函数 400）", () => {
		const url = new URL(
			buildShareCardUrl(ORIGIN, {
				title: "Redis 集群怎么选",
				date: "2026-11-26",
			}),
		);
		assert.equal(url.searchParams.has("type"), false);
		assert.equal(url.pathname.startsWith("/api/og/"), true);
		assert.equal(url.searchParams.get("title"), "Redis 集群怎么选");
		assert.equal(url.searchParams.get("date"), "2026-11-26");
	});

	it("中文标题按 encodeURIComponent 编码，解码后原样", () => {
		const url = buildShareCardUrl(ORIGIN, { title: "怎么选 Redis？" });
		assert.ok(url.includes("%E6%80%8E"));
		assert.equal(new URL(url).searchParams.get("title"), "怎么选 Redis？");
	});

	it("标签里的逗号被剥掉，最多 4 个", () => {
		const url = new URL(
			buildShareCardUrl(ORIGIN, {
				title: "t",
				tags: ["联网搜索", "站内,找文章", "找歌", "生成电台", "看天气"],
			}),
		);
		assert.equal(
			url.searchParams.get("tags"),
			"联网搜索,站内 找文章,找歌,生成电台",
		);
	});

	it("空标题回落到「未命名对话」", () => {
		const url = new URL(buildShareCardUrl(ORIGIN, { title: "   " }));
		assert.equal(url.searchParams.get("title"), UNTITLED_CONVERSATION);
	});

	it("slug 稳定：同样的内容拼出同一个地址（缓存与 ETag 靠它）", () => {
		const a = buildShareCardUrl(ORIGIN, { title: "同一个标题" });
		const b = buildShareCardUrl(ORIGIN, { title: "同一个标题" });
		assert.equal(a, b);
		assert.notEqual(a, buildShareCardUrl(ORIGIN, { title: "另一个标题" }));
	});

	it("base 末尾斜杠不会拼出双斜杠", () => {
		const url = buildShareCardUrl(`${ORIGIN}/`, { title: "t" });
		assert.equal(url.startsWith(`${ORIGIN}/api/og/`), true);
	});
});
