import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	SPEECH_MAX_CHARS,
	SpeechAudioCache,
	hasSpeakableText,
	speechSegments,
	splitForSpeech,
	stripMarkdownForSpeech,
} from "../src/utils/speech-core.ts";

/** 云函数的天花板（cloud-functions/_edge-tts.js 的 MAX_TEXT_CHARS） */
const CLOUD_LIMIT = 160;

describe("stripMarkdownForSpeech", () => {
	it("去掉围栏代码块，正文留着", () => {
		const md = [
			"先看这段：",
			"```ts",
			"const answer = 42;",
			"```",
			"就这样。",
		].join("\n");
		const text = stripMarkdownForSpeech(md);
		assert.ok(!text.includes("const answer"));
		assert.ok(!text.includes("```"));
		assert.ok(text.includes("先看这段"));
		assert.ok(text.includes("就这样"));
	});

	it("没有收尾栏的代码块（流式半截）也整段丢掉", () => {
		const text = stripMarkdownForSpeech("结论如下\n```js\nconst a = 1;");
		assert.equal(text, "结论如下");
	});

	it("行内代码留内容，去反引号", () => {
		assert.equal(stripMarkdownForSpeech("用 `Map` 缓存"), "用 Map 缓存");
	});

	it("URL 与邮箱不念", () => {
		const text = stripMarkdownForSpeech(
			"详见 https://cnb.cool/meowyyds/blog/-/issues/38 或 meow@example.com 。",
		);
		assert.ok(!text.includes("https"));
		assert.ok(!text.includes("example.com"));
		assert.ok(text.includes("详见"));
	});

	it("链接留文字，图片整条丢", () => {
		const text = stripMarkdownForSpeech(
			"看[这篇](https://x.dev/a) ![封面](https://x.dev/b.png) 就好",
		);
		assert.ok(text.includes("这篇"));
		assert.ok(!text.includes("x.dev"));
		assert.ok(!text.includes("封面"));
	});

	it("标题 / 引用 / 列表 / 分隔线 / 强调标记都清掉", () => {
		const md = [
			"## 小节",
			"> 引用一句",
			"- **第一**点",
			"1. 第二点",
			"---",
			"结尾",
		].join("\n");
		const text = stripMarkdownForSpeech(md);
		for (const mark of ["##", ">", "- ", "**", "---"]) {
			assert.ok(!text.includes(mark), `残留了 ${mark}`);
		}
		for (const word of ["小节", "引用一句", "第一点", "第二点", "结尾"]) {
			assert.ok(text.includes(word), `丢了 ${word}`);
		}
	});

	it("表格竖线与分隔行不念", () => {
		const md = ["| 方案 | 代价 |", "| --- | --- |", "| A | 低 |"].join("\n");
		const text = stripMarkdownForSpeech(md);
		assert.ok(!text.includes("|"));
		assert.ok(!text.includes("---"));
		assert.ok(text.includes("方案"));
		assert.ok(text.includes("低"));
	});

	it("HTML 标签与注释被剥掉", () => {
		const text = stripMarkdownForSpeech(
			"<div>正文</div><!-- 备注 --><br>下一行",
		);
		assert.ok(!text.includes("<"));
		assert.ok(!text.includes("备注"));
		assert.ok(text.includes("正文"));
		assert.ok(text.includes("下一行"));
	});

	it("空输入得到空串，不炸", () => {
		assert.equal(stripMarkdownForSpeech(""), "");
		assert.equal(stripMarkdownForSpeech("   \n\n "), "");
	});
});

describe("splitForSpeech", () => {
	it("空文本返回空数组", () => {
		assert.deepEqual(splitForSpeech(""), []);
		assert.deepEqual(splitForSpeech("   \n "), []);
	});

	it("短句不切，并为一段", () => {
		const segments = splitForSpeech("你好。今天周一。");
		assert.equal(segments.length, 1);
		assert.equal(segments[0], "你好。今天周一。");
	});

	it("长文本每段都不超过上限", () => {
		const sentence = "这是一句用来凑长度的中文，长度大概二十来个字。";
		const long = sentence.repeat(30);
		const segments = splitForSpeech(long);
		assert.ok(segments.length > 1);
		for (const segment of segments) {
			assert.ok(
				segment.length <= SPEECH_MAX_CHARS,
				`超长：${segment.length} > ${SPEECH_MAX_CHARS}`,
			);
			assert.ok(segment.length > 0);
		}
		// 拼回去内容不丢（换行与标点都在，只是被重新归拢）
		assert.equal(
			segments.join("").replace(/\s/g, ""),
			long.replace(/\s/g, ""),
		);
	});

	it("自定义上限也生效，且每段都低于云函数硬上限", () => {
		const long = "甲。".repeat(200);
		const segments = splitForSpeech(long, 60);
		for (const segment of segments) {
			assert.ok(segment.length <= 60);
			assert.ok(segment.length <= CLOUD_LIMIT);
		}
	});

	it("连续标点不产生空段", () => {
		const segments = splitForSpeech("真的吗？！不会吧……好的。");
		assert.equal(segments.length, 1);
		assert.equal(segments[0], "真的吗？！不会吧……好的。");
		assert.ok(segments.every((segment) => segment.trim().length > 0));
	});

	it("超长单句退到逗号处断", () => {
		const clause = "这一段有点长我们需要在逗号处断开，";
		const segments = splitForSpeech(clause.repeat(12), 80);
		for (const segment of segments) {
			assert.ok(segment.length <= 80, `超长：${segment.length}`);
		}
		// 断点落在标点上，不会把句子拦腰砍
		assert.ok(segments.slice(0, -1).every((segment) => /[，,]$/.test(segment)));
	});

	it("没有标点的长串按长度硬切，但不劈开 emoji", () => {
		const text = "🎉".repeat(100);
		const segments = splitForSpeech(text, 40);
		assert.ok(segments.length > 1);
		for (const segment of segments) {
			assert.ok(segment.length <= 40);
			assert.ok(!segment.includes("\uFFFD"));
			assert.equal(Array.from(segment).length * 2, segment.length);
		}
		assert.equal(segments.join(""), text);
	});

	it("换行也当句末：短了就合成一段，不留换行符", () => {
		const segments = splitForSpeech("第一行\n第二行");
		assert.equal(segments.length, 1);
		assert.equal(segments[0], "第一行第二行");
	});

	it("非法上限回落到默认值", () => {
		const long = "内容。".repeat(40);
		const fallback = splitForSpeech(long, 5);
		for (const segment of fallback) {
			assert.ok(segment.length <= SPEECH_MAX_CHARS);
		}
	});
});

describe("speechSegments", () => {
	it("先清洗再切段：整段含代码块的长回答不念符号", () => {
		const code = "```js\nfunction main() { return 1 }\n```";
		const body = "这段代码做的事很简单，就是把一加一算出来告诉你结果。";
		const md = `${body.repeat(8)}\n\n${code}\n\n${body.repeat(6)}`;
		const segments = speechSegments(md);
		assert.ok(segments.length > 1);
		for (const segment of segments) {
			assert.ok(segment.length <= SPEECH_MAX_CHARS);
			assert.ok(!segment.includes("```"));
			assert.ok(!segment.includes("function main"));
			assert.ok(!/^\s|\s$/.test(segment), `首尾有空白：${segment}`);
		}
	});

	it("纯代码回答得到空数组，调用方据此提示没得念", () => {
		assert.deepEqual(speechSegments("```\nSELECT 1;\n```"), []);
	});
});

describe("SpeechAudioCache", () => {
	/** 用一个数组当假的音频字节，方便断言取值 */
	const bytes = (label: string) => [label] as unknown as ArrayBuffer;

	it("存取同一条回答的同一段", () => {
		const cache = new SpeechAudioCache();
		cache.set("a#0", "第一段", bytes("x"));
		assert.deepEqual(cache.get("a#0", "第一段"), bytes("x"));
		assert.equal(cache.get("a#0", "第二段"), undefined);
		assert.equal(cache.get("b#0", "第一段"), undefined);
	});

	it("超过容量淘汰最久没用过的那条回答", () => {
		const cache = new SpeechAudioCache(2);
		cache.set("a#0", "段", bytes("a"));
		cache.set("b#0", "段", bytes("b"));
		// 摸一下 a，b 就成了最久没用的
		assert.ok(cache.get("a#0", "段"));
		cache.set("c#0", "段", bytes("c"));
		assert.equal(cache.size, 2);
		assert.ok(cache.hasAnswer("a#0"));
		assert.ok(!cache.hasAnswer("b#0"));
		assert.ok(cache.hasAnswer("c#0"));
	});

	it("同一条回答的多段互不覆盖", () => {
		const cache = new SpeechAudioCache(2);
		cache.set("a#0", "一", bytes("1"));
		cache.set("a#0", "二", bytes("2"));
		assert.deepEqual(cache.get("a#0", "一"), bytes("1"));
		assert.deepEqual(cache.get("a#0", "二"), bytes("2"));
	});

	it("非法容量与空 key 不炸", () => {
		const cache = new SpeechAudioCache(Number.NaN);
		assert.equal(cache.size, 0);
		cache.set("", "段", bytes("x"));
		cache.set("a#0", "", bytes("x"));
		assert.equal(cache.size, 0);
		assert.equal(cache.get("", "段"), undefined);
	});

	it("clear 清空所有条目", () => {
		const cache = new SpeechAudioCache(3);
		cache.set("a#0", "段", bytes("a"));
		cache.clear();
		assert.equal(cache.size, 0);
		assert.equal(cache.get("a#0", "段"), undefined);
	});
});

describe("hasSpeakableText", () => {
	it("有正文就是有得念", () => {
		assert.equal(hasSpeakableText("就是这句话"), true);
		assert.equal(hasSpeakableText("```js\nconst a = 1\n```\n还有一句"), true);
	});

	it("纯代码块 / 空白 / 空串没得念", () => {
		assert.equal(hasSpeakableText(""), false);
		assert.equal(hasSpeakableText("   \n "), false);
		assert.equal(hasSpeakableText("```js\nconst a = 1;\n```"), false);
		assert.equal(hasSpeakableText("~~~\nSELECT 1;\n~~~"), false);
	});
});
