import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	formatDuration,
	strayRadioCard,
	toRadioQueue,
	toolRadioCard,
} from "../src/components/chat/radio-card.ts";

const payload = (tracks: unknown[], title?: string) =>
	JSON.stringify({ card: { title, tracks } });

describe("toolRadioCard", () => {
	it("解析出曲目与串词，缺字段的条目丢掉", () => {
		const card = toolRadioCard(
			payload([
				{
					id: "1",
					name: "出山",
					artists: "花粥 / 王胜娚",
					cover: "https://example.com/a.jpg",
					duration: 200,
					intro: "先来一首《出山》。",
				},
				{ id: "", name: "没有 id" },
				{ id: "2", name: "" },
			]),
		);
		assert.ok(card);
		assert.equal(card.tracks.length, 1);
		assert.equal(card.tracks[0].name, "出山");
		assert.equal(card.tracks[0].intro, "先来一首《出山》。");
		assert.equal(card.title, "电台");
	});

	it("同一首重复出现只留一次", () => {
		const card = toolRadioCard(
			payload([
				{ id: "1", name: "A" },
				{ id: "1", name: "A" },
			]),
		);
		assert.equal(card?.tracks.length, 1);
	});

	it("不是播放卡形状时返回 null（站内检索的结果不该被画成电台）", () => {
		assert.equal(
			toolRadioCard(JSON.stringify({ posts: [{ title: "x", url: "/y" }] })),
			null,
		);
		assert.equal(
			toolRadioCard(JSON.stringify({ card: { tracks: "nope" } })),
			null,
		);
		assert.equal(toolRadioCard("{"), null);
		assert.equal(toolRadioCard(undefined), null);
	});

	it("标题为空时回落成「电台」", () => {
		const card = toolRadioCard(payload([{ id: "1", name: "A" }], "   "));
		assert.equal(card?.title, "电台");
	});
});

describe("toRadioQueue", () => {
	it("秒转毫秒，串词按下标对齐", () => {
		const card = toolRadioCard(
			payload([
				{ id: "1", name: "A", duration: 200, intro: "第一首" },
				{ id: "2", name: "B", duration: 0, intro: "" },
			]),
		);
		assert.ok(card);
		const queue = toRadioQueue(card);
		assert.deepEqual(
			queue.tracks.map((track) => track.duration),
			[200_000, 0],
		);
		assert.deepEqual(queue.intros, ["第一首", ""]);
		// 歌手缺失时给个占位，播放器组件里直接显示它
		assert.equal(queue.tracks[0].artists, "未知歌手");
	});
});

describe("曲库来源", () => {
	it("显式的 source 原样带上，缺省时按 id 形状兜底", () => {
		const card = toolRadioCard(
			payload([
				{ id: "287398", name: "网易云曲目" },
				{ id: "003hKob536i6FA", name: "QQ 曲目" },
				{ id: "001bLkWD2EYA4P", name: "带显式来源", source: "qq" },
			]),
		);
		assert.ok(card);
		assert.deepEqual(
			card.tracks.map((track) => track.source),
			["netease", "qq", "qq"],
		);
	});

	it("source 一直传到播放器队列，不会被丢掉", () => {
		const card = toolRadioCard(
			payload([{ id: "003hKob536i6FA", name: "起风了", source: "qq" }]),
		);
		assert.ok(card);
		assert.equal(toRadioQueue(card).tracks[0].source, "qq");
	});
});

describe("formatDuration", () => {
	it("秒转 m:ss，非法值给空串", () => {
		assert.equal(formatDuration(0), "");
		assert.equal(formatDuration(Number.NaN), "");
		assert.equal(formatDuration(65), "1:05");
		assert.equal(formatDuration(600), "10:00");
	});
});

/**
 * 旧会话里的补救：模型把 radio_play 的参数当正文吐出来，服务端当时只删了
 * DSML 标记、没吞参数体，正文里就留下一整段曲目 JSON。这段要能就地还原成播放卡。
 */
describe("strayRadioCard", () => {
	// 线上截图里的原样形状
	const stray = JSON.stringify([
		{
			id: "1404797306",
			name: "權御天下",
			artist: "洛天依Official",
			source: "netease",
			note: "开场就来得硬——古风大鼓一响，下午三点的困劲儿直接掀翻。",
		},
		{
			id: "1345872140",
			name: "勾指起誓",
			artist: "洛天依Official / ilem",
			source: "netease",
			note: "ilem 给天依写的小甜歌。",
		},
	]);

	it("把漏进正文的曲目 JSON 还原成播放卡", () => {
		const card = strayRadioCard(stray);
		assert.ok(card);
		assert.equal(card.tracks.length, 2);
		assert.equal(card.tracks[0].name, "權御天下");
		// 模型写的是 artist / note，播放卡要的是 artists / intro
		assert.equal(card.tracks[0].artists, "洛天依Official");
		assert.equal(card.tracks[1].intro, "ilem 给天依写的小甜歌。");
		assert.equal(card.tracks[0].source, "netease");
		// qq 的 songmid 形状能按 id 识别出来
		assert.equal(
			strayRadioCard(JSON.stringify([{ id: "003hKob536i6FA", name: "起风了", artist: "x" }]))?.tracks[0]
				.source,
			"qq",
		);
	});

	it("别的 JSON 数组不会被硬画成电台", () => {
		// 站内检索 / 一般回答里的数组：没有歌名歌手的形状
		assert.equal(strayRadioCard(JSON.stringify([{ title: "x", url: "/y" }])), null);
		assert.equal(strayRadioCard(JSON.stringify([1, 2, 3])), null);
		assert.equal(strayRadioCard(JSON.stringify(["a", "b"])), null);
		// 有 id / name 但完全不像歌（没有歌手、来源、串词）
		assert.equal(strayRadioCard(JSON.stringify([{ id: "1", name: "a" }])), null);
		// 不是一整段数组的正文不碰
		assert.equal(strayRadioCard(`说明：\n${stray}`), null);
		assert.equal(strayRadioCard(""), null);
		assert.equal(strayRadioCard(undefined), null);
		assert.equal(strayRadioCard("["), null);
	});
});
