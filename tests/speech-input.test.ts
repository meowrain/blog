import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	SPEECH_INPUT_OPTIONS,
	VOICE_AUTOSEND_KEY,
	type SpeechResultListLike,
	canUseSpeechInput,
	flushTranscript,
	isSilentSpeechError,
	mergeTranscript,
	readAutoSend,
	rebaseDraft,
	readRecognitionResults,
	selectionAtEnd,
	speechErrorNotice,
	voiceTransition,
	writeAutoSend,
} from "../src/utils/speech-input-core.ts";

/** 拼一份 Web Speech API 的 `results`：`[["文本", true], ...]`，第二项是 isFinal */
function results(list: [string, boolean][]): SpeechResultListLike {
	const out = Object.assign(
		{
			length: list.length,
		},
		{},
	) as unknown as SpeechResultListLike;
	list.forEach(([transcript, isFinal], i) => {
		Object.assign(out, {
			[i]: { isFinal, length: 1, 0: { transcript, confidence: 0.9 } },
		});
	});
	return out;
}

describe("mergeTranscript", () => {
	it("首次合并：空草稿直接落文本", () => {
		assert.equal(mergeTranscript("", "帮我看看这段代码"), "帮我看看这段代码");
	});

	it("已有草稿追加在末尾，不覆盖原文", () => {
		assert.equal(
			mergeTranscript("先问一句：", "Redis 的持久化怎么做"),
			"先问一句：Redis 的持久化怎么做",
		);
	});

	it("中文之间不补空格", () => {
		assert.equal(mergeTranscript("你好", "世界"), "你好世界");
		assert.equal(
			mergeTranscript("这是个问句。", "然后呢"),
			"这是个问句。然后呢",
		);
	});

	it("与英文 / 数字相邻时补一个空格", () => {
		assert.equal(mergeTranscript("用 Redis", "解释一下"), "用 Redis 解释一下");
		assert.equal(mergeTranscript("hello", "world"), "hello world");
		assert.equal(
			mergeTranscript("版本 5", "7 有什么区别"),
			"版本 5 7 有什么区别",
		);
	});

	it("草稿以换行结尾时直接另起一行，不加空格", () => {
		assert.equal(mergeTranscript("第一行\n", "第二行"), "第一行\n第二行");
		assert.equal(mergeTranscript("hello\n", "world"), "hello\nworld");
	});

	it("空识别结果原样返回草稿", () => {
		assert.equal(mergeTranscript("已经写好的", ""), "已经写好的");
		assert.equal(mergeTranscript("已经写好的", "   "), "已经写好的");
		assert.equal(mergeTranscript("", ""), "");
	});

	it("识别文本前后的空白被吃掉，不会残留双空格", () => {
		assert.equal(mergeTranscript("hi", "  there  "), "hi there");
		assert.equal(mergeTranscript("hi ", "there"), "hi there");
	});
});

describe("flushTranscript", () => {
	it("按顺序把没结算的定稿拼进草稿", () => {
		assert.equal(
			flushTranscript("旧的：", ["第一句", "第二句"]),
			"旧的：第一句第二句",
		);
	});

	it("没有待结算的定稿就不动草稿（停止后不重复追加）", () => {
		assert.equal(flushTranscript("已经拼好的第一句", []), "已经拼好的第一句");
	});
});

describe("rebaseDraft", () => {
	it("用户没动输入框：中间结果整段剪掉，露出他自己写的字", () => {
		assert.equal(rebaseDraft("我写的今天天气", "今天天气"), "我写的");
	});

	it("中间结果带补出来的空格时也剪得掉", () => {
		assert.equal(rebaseDraft("用 Redis 解释", " 解释"), "用 Redis");
	});

	it("用户在中间结果后面接着写了字：原样返回，不丢他的输入", () => {
		assert.equal(
			rebaseDraft("我写的今天天气不错", "今天天气"),
			"我写的今天天气不错",
		);
	});

	it("没有中间结果就不动", () => {
		assert.equal(rebaseDraft("已经定稿的", ""), "已经定稿的");
	});
});

describe("voiceTransition", () => {
	it("start：idle → listening，重复 start 不重开", () => {
		assert.deepEqual(voiceTransition("idle", "start"), {
			next: "listening",
			restart: false,
			flush: false,
		});
		assert.equal(voiceTransition("listening", "start").next, "listening");
	});

	it("stop：listening → finalizing，等最后一次定稿", () => {
		assert.deepEqual(voiceTransition("listening", "stop"), {
			next: "finalizing",
			restart: false,
			flush: false,
		});
	});

	it("end：用户没喊停（listening）时续听，iOS 分段靠这条", () => {
		assert.deepEqual(voiceTransition("listening", "end"), {
			next: "listening",
			restart: true,
			flush: false,
		});
	});

	it("end：用户喊了停（finalizing）就收摊，不再续听", () => {
		assert.deepEqual(voiceTransition("finalizing", "end"), {
			next: "idle",
			restart: false,
			flush: true,
		});
	});

	it("error：不管在哪个状态都回到 idle，且要收尾已定稿的文本", () => {
		assert.deepEqual(voiceTransition("listening", "error"), {
			next: "idle",
			restart: false,
			flush: true,
		});
		assert.equal(voiceTransition("idle", "error").flush, false);
	});

	it("一整轮「说一句」的状态序列：listening → finalizing → idle", () => {
		let state = voiceTransition("idle", "start").next;
		assert.equal(state, "listening");
		// iOS 停顿一次：续听之后还是 listening
		const pause = voiceTransition(state, "end");
		assert.equal(pause.restart, true);
		state = pause.next;
		assert.equal(state, "listening");
		state = voiceTransition(state, "stop").next;
		assert.equal(state, "finalizing");
		const done = voiceTransition(state, "end");
		assert.equal(done.next, "idle");
		assert.equal(done.restart, false);
		assert.equal(done.flush, true);
	});
});

describe("readRecognitionResults", () => {
	it("中间结果取最新那条，定稿按顺序交出", () => {
		const r = readRecognitionResults(
			results([
				["你好", true],
				["今天", false],
			]),
			0,
		);
		assert.deepEqual(r.finals, ["你好"]);
		assert.equal(r.interim, "今天");
		assert.equal(r.consumedFinals, 1);
	});

	it("同一句被 onresult 反复回调时只结算一次（停止后不重复追加）", () => {
		const first = readRecognitionResults(results([["你好", true]]), 0);
		assert.deepEqual(first.finals, ["你好"]);
		const again = readRecognitionResults(
			results([["你好", true]]),
			first.consumedFinals,
		);
		assert.deepEqual(again.finals, []);
		const merged = flushTranscript(
			flushTranscript("", first.finals),
			again.finals,
		);
		assert.equal(merged, "你好");
	});

	it("中间结果转正是同一下标上的迁移，不会被漏掉", () => {
		let consumed = 0;
		const interim = readRecognitionResults(
			results([["今天天", false]]),
			consumed,
		);
		assert.equal(interim.interim, "今天天");
		consumed = interim.consumedFinals;
		const final = readRecognitionResults(
			results([["今天天气不错", true]]),
			consumed,
		);
		assert.deepEqual(final.finals, ["今天天气不错"]);
		assert.equal(final.interim, "");
	});

	it("空列表不抛异常", () => {
		const r = readRecognitionResults(results([]), 0);
		assert.deepEqual(r.finals, []);
		assert.equal(r.interim, "");
	});

	it("multi 段定稿累积顺序正确", () => {
		const r = readRecognitionResults(
			results([
				["第一段", true],
				["第二段", true],
				["第三段", false],
			]),
			0,
		);
		assert.deepEqual(r.finals, ["第一段", "第二段"]);
		assert.equal(r.interim, "第三段");
		assert.equal(r.consumedFinals, 2);
	});
});

describe("识别的参数与特性检测", () => {
	it("lang / interimResults / continuous 按规格", () => {
		assert.equal(SPEECH_INPUT_OPTIONS.lang, "zh-CN");
		assert.equal(SPEECH_INPUT_OPTIONS.interimResults, true);
		assert.equal(SPEECH_INPUT_OPTIONS.continuous, true);
	});

	it("支持且安全上下文才渲染麦克风", () => {
		assert.equal(
			canUseSpeechInput({ supported: true, secureContext: true }),
			true,
		);
		assert.equal(
			canUseSpeechInput({ supported: false, secureContext: true }),
			false,
		);
		assert.equal(
			canUseSpeechInput({ supported: true, secureContext: false }),
			false,
		);
	});
});

describe("自动发送开关", () => {
	it("默认关，只认明确的真值", () => {
		assert.equal(readAutoSend(null), false);
		assert.equal(readAutoSend("0"), false);
		assert.equal(readAutoSend("yes"), false);
		assert.equal(readAutoSend("1"), true);
		assert.equal(readAutoSend("true"), true);
	});

	it("写回的值能被再读出来", () => {
		assert.equal(readAutoSend(writeAutoSend(true)), true);
		assert.equal(readAutoSend(writeAutoSend(false)), false);
	});

	it("localStorage key 按 Issue 约定", () => {
		assert.equal(VOICE_AUTOSEND_KEY, "eo_chat_voice_autosend");
	});
});

describe("错误处理", () => {
	it("no-speech / aborted 静默", () => {
		assert.equal(isSilentSpeechError("no-speech"), true);
		assert.equal(isSilentSpeechError("aborted"), true);
		assert.equal(isSilentSpeechError("not-allowed"), false);
	});

	it("权限被拒 / 不安全上下文都给中文提示", () => {
		assert.match(speechErrorNotice("not-allowed") ?? "", /麦克风/);
		assert.match(speechErrorNotice("service-not-allowed") ?? "", /麦克风/);
		assert.match(speechErrorNotice("insecure") ?? "", /HTTPS/);
		assert.match(speechErrorNotice("network") ?? "", /网络/);
		assert.equal(speechErrorNotice("no-speech"), null);
	});
});

describe("selectionAtEnd", () => {
	it("光标落在末尾", () => {
		assert.deepEqual(selectionAtEnd(12), [12, 12]);
		assert.deepEqual(selectionAtEnd(0), [0, 0]);
	});
});
