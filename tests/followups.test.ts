import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	type FollowupInput,
	LONG_ANSWER_CHARS,
	MAX_FOLLOWUPS,
	buildFollowups,
	extractTopic,
	hasCodeBlock,
} from "../src/utils/followups.ts";

/** 界面上「至少给两条」是产品约定，但被 used 吃光时允许为空，所以只在没 used 的用例里断言它 */
const MIN_EXPECTED = 2;

function input(over: Partial<FollowupInput> = {}): FollowupInput {
	return {
		question: "",
		answer: "",
		toolNames: [],
		hasCode: false,
		hasSources: false,
		...over,
	};
}

/** 代码块场景：回答里贴了一段可运行的示例 */
describe("代码块场景", () => {
	it("命中代码类建议", () => {
		const out = buildFollowups(
			input({
				question: "Svelte 5 里 $state 怎么用？",
				answer: "这样写：\n\n```js\nlet count = $state(0);\n```\n\n自增即可。",
				hasCode: true,
			}),
		);
		assert.ok(
			out.some((t) => t.includes("边界情况")),
			out.join(" / "),
		);
	});

	it("hasCode 为 false 但正文里有围栏，也认", () => {
		const out = buildFollowups(
			input({ question: "写个快排", answer: "```ts\nconst a = 1;\n```" }),
		);
		assert.ok(
			out.some((t) => t.includes("代码")),
			out.join(" / "),
		);
	});

	it("~~~ 围栏也算代码", () => {
		assert.equal(hasCodeBlock("~~~py\nprint(1)\n~~~"), true);
		assert.equal(hasCodeBlock("行内 `code` 不算"), false);
	});
});

/** 联网搜索场景：这一轮真的调过 web_search */
describe("web_search 场景", () => {
	it("命中来源类建议", () => {
		const out = buildFollowups(
			input({
				question: "最近有什么值得关注的 AI 新闻？",
				answer: "最近主要有两件事：模型降价和开源权重。",
				toolNames: ["web_search"],
				hasSources: true,
			}),
		);
		assert.ok(
			out.some((t) => t.includes("来源")),
			out.join(" / "),
		);
	});

	it("没调过 web_search 就不出联网建议", () => {
		const out = buildFollowups(
			input({ question: "什么是闭包", answer: "就是带着环境的函数。" }),
		);
		assert.ok(!out.some((t) => t.includes("来源")), out.join(" / "));
	});

	it("站内检索命中时，把文章要过来", () => {
		const out = buildFollowups(
			input({
				question: "站内有没有讲 Rust 的文章？",
				answer: "有几篇。",
				toolNames: ["search"],
				hasSources: true,
			}),
		);
		assert.ok(out.includes("把站内相关文章列出来"), out.join(" / "));
	});
});

/** 长回答场景：正文超过阈值就该收敛一下 */
describe("长回答场景", () => {
	it("正文超过阈值命中总结类建议", () => {
		const out = buildFollowups(
			input({
				question: "讲讲 CAP 定理",
				answer: "啊".repeat(LONG_ANSWER_CHARS + 1),
			}),
		);
		assert.ok(out.includes("用三句话总结一下"), out.join(" / "));
	});

	it("刚好等于阈值不算长（边界）", () => {
		const out = buildFollowups(
			input({ question: "随便说说", answer: "啊".repeat(LONG_ANSWER_CHARS) }),
		);
		assert.ok(!out.includes("用三句话总结一下"), out.join(" / "));
	});

	it("代码块不计入篇幅：长代码 + 短正文不触发总结", () => {
		const out = buildFollowups(
			input({
				question: "这段代码怎么写",
				answer: `短说明。\n\n\`\`\`js\n${"const a = 1;\n".repeat(200)}\`\`\``,
				hasCode: true,
			}),
		);
		assert.ok(!out.includes("用三句话总结一下"), out.join(" / "));
	});
});

describe("最多 3 条", () => {
	it("全部规则同时命中也不超过 3 条", () => {
		const out = buildFollowups(
			input({
				question: "Svelte 5 的 $state 和 $derived 有什么区别？",
				answer: `一般来说可能是这样：\n\`\`\`js\nlet a = $state(0);\n\`\`\`\n${"啊".repeat(LONG_ANSWER_CHARS + 10)}`,
				toolNames: ["web_search", "search", "radio_tracks"],
				hasCode: true,
				hasSources: true,
			}),
		);
		assert.equal(out.length, MAX_FOLLOWUPS);
	});

	it("单独一条也去重：同一条说法不会出现两次", () => {
		const out = buildFollowups(
			input({
				question: "什么是闭包",
				answer: "就是带着环境的函数。",
				hasCode: true,
			}),
		);
		assert.equal(new Set(out).size, out.length);
	});
});

describe("去重与会话内已用集合", () => {
	it("used 里的句子一条都不再出现", () => {
		const base = input({
			question: "Svelte 5 的 $state 和 $derived 有什么区别？",
			answer: `一般来说是这样：\n\`\`\`js\nlet a = $state(0);\n\`\`\`\n${"啊".repeat(LONG_ANSWER_CHARS + 10)}`,
			toolNames: ["web_search"],
			hasCode: true,
			hasSources: true,
		});
		const first = buildFollowups(base);
		assert.equal(first.length, MAX_FOLLOWUPS);
		// 候选池（含兜底）远多于 3 条，所以第二批应当全是新句子
		const second = buildFollowups({ ...base, used: first });
		for (const text of first) {
			assert.ok(!second.includes(text), `不该重复推出「${text}」`);
		}
	});

	it("候选全被用过时返回空列表：重复推不如不推", () => {
		const out = buildFollowups(
			input({
				used: [
					"举个具体例子",
					"展开讲讲第 2 点",
					"换个更简单的说法",
					"还有别的角度吗？",
				],
			}),
		);
		assert.deepEqual(out, []);
	});

	it("闲聊连着两轮也不撞句子", () => {
		const first = buildFollowups(
			input({ question: "今天天气不错", answer: "是呀。" }),
		);
		assert.ok(first.length >= MIN_EXPECTED);
		const second = buildFollowups(
			input({ question: "今天天气不错", answer: "是呀。", used: first }),
		);
		for (const text of first) assert.ok(!second.includes(text), text);
	});
});

describe("空输入的兜底", () => {
	it("问题和回答都空时给兜底建议", () => {
		const out = buildFollowups(input());
		assert.ok(out.includes("举个具体例子"), out.join(" / "));
		assert.ok(out.length >= MIN_EXPECTED && out.length <= MAX_FOLLOWUPS);
	});

	it("只有空白也算空", () => {
		const out = buildFollowups(input({ question: "   ", answer: "\n\n" }));
		assert.ok(out.length >= MIN_EXPECTED, out.join(" / "));
	});

	it("至少 2 条：规则只命中一条时也用兜底补齐", () => {
		const out = buildFollowups(
			input({ question: "什么是闭包", answer: "就是带着环境的函数。" }),
		);
		assert.ok(out.length >= MIN_EXPECTED, out.join(" / "));
	});
});

describe("贴问题的关键词", () => {
	it("中文问题抽出主题词", () => {
		assert.equal(extractTopic("什么是 Redis 持久化"), "Redis");
	});

	it("套话与语气词都剥掉", () => {
		assert.equal(extractTopic("用大白话解释一下 CAP 定理"), "CAP");
	});

	it("英文问题抽到专有名词", () => {
		assert.equal(extractTopic("How do I use Svelte 5 runes?"), "Svelte");
	});

	it("只在回答里出现过的词优先", () => {
		// 两个候选都带字母，「在回答里出现过」这一档把 Vue 顶上来
		assert.equal(
			extractTopic("Svelte 和 Nuxt 哪个好", "Nuxt 更贴近服务端。"),
			"Nuxt",
		);
	});

	it("纯虚词问题抽不出主题，返回空串", () => {
		assert.equal(extractTopic("怎么办"), "");
	});

	it("陈述句抽不出名词时，不拼「再多讲讲『一整句话』」", () => {
		// 「今天天气不错，随便聊聊」是陈述不是提问，抽出的「主题」是一句话，
		// 套进模板会很怪 —— 这条让给兜底句
		const out = buildFollowups(
			input({ question: "今天天气不错，随便聊聊", answer: "是啊。" }),
		);
		assert.ok(!out.some((t) => t.includes("今天天气不错")), out.join(" / "));
		assert.ok(out.includes("举个具体例子"), out.join(" / "));
	});

	it("陈述句里的专有名词仍然当主题", () => {
		const out = buildFollowups(
			input({ question: "Redis 持久化的两种方式", answer: "RDB 和 AOF。" }),
		);
		assert.ok(
			out.some((t) => t.includes("Redis")),
			out.join(" / "),
		);
	});

	it("主题会进到建议里", () => {
		const out = buildFollowups(
			input({ question: "什么是 Redis 持久化", answer: "RDB 和 AOF 两种。" }),
		);
		assert.ok(
			out.some((t) => t.includes("Redis")),
			out.join(" / "),
		);
	});
});
