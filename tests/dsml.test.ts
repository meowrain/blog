import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createDsmlFilter, stripDsml } from "../agents/_shared.ts";

/**
 * 线上真实泄漏的形态：模型把工具调用写成双竖线、带属性的 DSML 标记当正文吐出来。
 * 单层 `<｜…｜>` 的正则匹配不到它（`｜>` 后面还跟着属性），整段就漏到访客眼前。
 */
const LEAKED = [
	"<｜｜DSML｜｜ calls>",
	'<｜｜DSML｜｜ invoke name="radio_play">',
	'<｜｜DSML｜｜ parameter name="tracks" string="false">["3440441479"]',
	"</｜｜DSML｜｜ parameter>",
	"</｜｜DSML｜｜ invoke>",
	"</｜｜DSML｜｜ calls>",
].join("\n");

describe("stripDsml", () => {
	it("清掉带属性的双层竖线标记", () => {
		const cleaned = stripDsml(LEAKED);
		assert.ok(!cleaned.includes("DSML"), `还残留标记：${cleaned}`);
		assert.ok(!cleaned.includes("invoke"), `还残留调用体：${cleaned}`);
	});

	it("原来的单竖线 token 照旧清掉", () => {
		assert.equal(
			stripDsml("<｜tool▁calls▁begin｜>ok<｜tool▁calls▁end｜>"),
			"ok",
		);
	});

	it("普通正文与代码里的尖括号不动", () => {
		const text = "这是一段 a < b 的代码，竖线 | 也正常。";
		assert.equal(stripDsml(text), text);
	});
});

describe("createDsmlFilter", () => {
	it("逐 token 到达时不会漏出半个标记", () => {
		const filter = createDsmlFilter();
		let output = "";
		for (const piece of [
			"<",
			"｜｜DSML｜｜",
			" calls",
			">",
			"\n",
			'<｜｜DSML｜｜ invoke name="radio_play">',
			"\n",
			"</｜｜DSML｜｜ invoke>",
			"\n",
			"</｜｜DSML｜｜ calls>",
		]) {
			output += filter.feed(piece);
		}
		output += filter.flush();
		assert.ok(!output.includes("DSML"), `漏出来了：${output}`);
	});

	it("正常文本照常吐出，被扣住的尾巴由 flush 补上", () => {
		const filter = createDsmlFilter();
		let output = filter.feed("这是一段 a < b 的代码。");
		output += filter.flush();
		assert.equal(output, "这是一段 a < b 的代码。");
	});

	it("命中次数可观测", () => {
		const filter = createDsmlFilter();
		filter.feed("<｜tool▁calls▁begin｜>");
		assert.ok(filter.hits > 0);
	});
});

/**
 * 线上真正的 bug：标记删干净了，`invoke` 与 `/invoke` 之间的**参数体**却裸着留下 ——
 * 访客看到一屏曲目 JSON，播放卡却不出。这块内容必须整块吞掉，
 * 同时把 parameter 解析成可以真正执行的工具调用。
 */
describe("createDsmlFilter 的块处理", () => {
	const leaked = [
		"<｜｜DSML｜｜ calls>",
		'<｜｜DSML｜｜ invoke name="radio_play">',
		'<｜｜DSML｜｜ parameter name="title" string="true">洛天依专场</｜｜DSML｜｜ parameter>',
		'<｜｜DSML｜｜ parameter name="picks" string="false">[{"id":"1404797306","name":"權御天下","artist":"洛天依Official","note":"开场就来得硬"}]</｜｜DSML｜｜ parameter>',
		"</｜｜DSML｜｜ invoke>",
		"</｜｜DSML｜｜ calls>",
	].join("\n");

	it("参数体不会漏到正文里", () => {
		const filter = createDsmlFilter();
		let output = "";
		for (const chunk of leaked.split(/(?=｜)/)) output += filter.feed(chunk);
		output += filter.flush();
		assert.equal(output.trim(), "");
	});

	it("字符级切开也不会漏（含 `</` 前缀）", () => {
		const filter = createDsmlFilter();
		let output = "";
		for (const ch of leaked) output += filter.feed(ch);
		output += filter.flush();
		assert.equal(output.trim(), "");
	});

	it("把泄漏的调用解析成一条可执行的工具调用", () => {
		const filter = createDsmlFilter();
		filter.feed(leaked);
		filter.flush();
		assert.equal(filter.calls.length, 1);
		const [call] = filter.calls;
		assert.equal(call.name, "radio_play");
		assert.equal(call.args.title, "洛天依专场");
		const picks = call.args.picks as { id: string; note: string }[];
		assert.equal(picks.length, 1);
		assert.equal(picks[0].id, "1404797306");
		// string="false" 的 parameter 必须按 JSON 解，串词才拿得到
		assert.equal(picks[0].note, "开场就来得硬");
	});

	it("块被截断时已解析到的部分照样保留，且不漏内容", () => {
		const filter = createDsmlFilter();
		const cut = leaked.slice(0, leaked.indexOf("</｜｜DSML｜｜ invoke>"));
		let output = filter.feed(cut);
		output += filter.flush();
		assert.equal(output.trim(), "");
		assert.equal(filter.calls.length, 1);
	});

	it("普通尖括号不被当成块", () => {
		const filter = createDsmlFilter();
		let output = filter.feed("if (a < b && c > d) { return '<invoke>'; }");
		output += filter.flush();
		assert.equal(output, "if (a < b && c > d) { return '<invoke>'; }");
		assert.equal(filter.calls.length, 0);
	});

	it("invoke 忘了闭合时，后面的正文不会被一起吞掉", () => {
		const filter = createDsmlFilter();
		const broken = `<｜｜DSML｜｜ invoke name="radio_play">\n${"x".repeat(9000)}\n后面这句是真回答。`;
		let output = "";
		for (const ch of broken) output += filter.feed(ch);
		output += filter.flush();
		assert.ok(output.includes("后面这句是真回答"), `正文被吞了：${output.slice(0, 80)}`);
		// 截断的块参数不可信：宁可不出卡，也不能拿半截参数去点歌
		assert.equal(filter.calls.length, 0);
	});
});
