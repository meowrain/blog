import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseToolArgs } from "../agents/_tool-args.ts";

/**
 * 线上出过的事故：模型一轮里并发发四个 radio_tracks，其中几个的 args
 * 不是合法 JSON（上游流被截断 / 尾逗号），引擎直接判「调用失败」，
 * 界面上四张红色「这次没成功」，模型却不知道自己参数写错了。
 * 这里是那道兜底 —— 能修的就修，修不好至少把原始 args 回灌给模型。
 */
describe("parseToolArgs", () => {
	it("合法 JSON 原样解析", () => {
		assert.deepEqual(parseToolArgs('{"mode":"artist","artist":"洛天依"}'), {
			mode: "artist",
			artist: "洛天依",
		});
	});

	it("空参数当成空对象", () => {
		assert.deepEqual(parseToolArgs("  "), {});
	});

	it("去掉尾逗号", () => {
		assert.deepEqual(parseToolArgs('{"query":"周传雄",}'), { query: "周传雄" });
		assert.deepEqual(parseToolArgs('{"picks":[{"id":"1"},]}'), {
			picks: [{ id: "1" }],
		});
	});

	it("去掉 // 行注释", () => {
		assert.deepEqual(parseToolArgs('{\n  "query": "花粥" // 歌手名\n}'), {
			query: "花粥",
		});
	});

	it("截断在对象中间时补右括号", () => {
		assert.deepEqual(
			parseToolArgs('{"picks":[{"id":"1992339351","intro":"这一首'),
			{ picks: [{ id: "1992339351", intro: "这一首" }] },
		);
	});

	it("截断在冒号后面时补 null", () => {
		assert.deepEqual(parseToolArgs('{"query":'), { query: null });
	});

	it("本来就不合法（括号错配）时照样抛，不硬补", () => {
		assert.throws(() => parseToolArgs('{"query": "x"]'), SyntaxError);
	});
});
