import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	type MirrorToolTrace,
	type MirrorTurn,
	type RestoredPart,
	planEdit,
	planRegenerate,
	pushMirror,
	toolTraceFromParts,
	truncateBefore,
} from "../src/utils/chat-core.ts";
import { mirrorForRequest } from "../src/utils/chat-images.ts";

function toolPart(
	name: string,
	overrides: Partial<{
		status: string;
		args: string;
		summary: string;
		content: string;
	}> = {},
) {
	return {
		kind: "tool" as const,
		id: `call_${name}`,
		name,
		args: overrides.args ?? "{}",
		status: overrides.status ?? "done",
		summary: overrides.summary ?? "ok",
		content: overrides.content ?? "result",
	};
}

describe("toolTraceFromParts", () => {
	it("没有 parts / 只有文本片段时返回 undefined（调用方不写字段）", () => {
		assert.equal(toolTraceFromParts(undefined), undefined);
		assert.equal(toolTraceFromParts(null), undefined);
		assert.equal(toolTraceFromParts([]), undefined);
		assert.equal(
			toolTraceFromParts([{ kind: "text", content: "你好" }]),
			undefined,
		);
	});

	it("只提取 kind === 'tool'，保留 name/args/summary/ok/content", () => {
		const trace = toolTraceFromParts([
			{ kind: "text", content: "我先查一下" },
			toolPart("search_site", { args: '{"q":"astro"}', summary: "3 条" }),
		]);
		assert.ok(trace);
		assert.equal(trace.length, 1);
		assert.deepEqual(trace[0], {
			name: "search_site",
			args: '{"q":"astro"}',
			summary: "3 条",
			content: "result",
			ok: true,
		});
	});

	it("ok 判定：status=error/failed 为 false，done/running 为 true；显式 ok 优先", () => {
		const runtimeParts = [
			toolPart("ok_tool", { status: "done" }),
			toolPart("bad_tool", { status: "error" }),
			toolPart("fail_tool", { status: "failed" }),
			toolPart("running_tool", { status: "running" }),
		];
		const trace = toolTraceFromParts(runtimeParts);
		assert.ok(trace);
		assert.deepEqual(
			trace.map((t) => t.ok),
			[true, false, false, true],
		);

		// /history 回放的 RestoredPart 带显式 status（done/error），不带显式 ok
		const restored: RestoredPart[] = [
			{
				kind: "tool",
				id: "c1",
				name: "read_article",
				args: "{}",
				summary: "ok",
				content: "正文",
				status: "done",
			},
			{
				kind: "tool",
				id: "c2",
				name: "bad",
				args: "{}",
				summary: "失败",
				content: "",
				status: "error",
			},
		];
		const fromRestored = toolTraceFromParts(restored);
		assert.ok(fromRestored);
		assert.deepEqual(
			fromRestored.map((t) => t.ok),
			[true, false],
		);
		assert.equal(
			toolTraceFromParts([{ kind: "tool", name: "", status: "done" }]),
			undefined,
		);
	});

	it("单条 content 截到 ~1400 字符并带省略标记", () => {
		const huge = "字".repeat(5000);
		const trace = toolTraceFromParts([
			toolPart("read_article", { content: huge }),
		]);
		assert.ok(trace);
		assert.equal(trace.length, 1);
		const content = trace[0].content ?? "";
		assert.ok(content.length < huge.length);
		assert.ok(content.length <= 1400 + "…（已截断）".length);
		assert.ok(content.startsWith("字".repeat(1400)));
		assert.ok(content.endsWith("…（已截断）"));
	});

	it("未超限的 content/args/summary 原样保留", () => {
		const trace = toolTraceFromParts([
			toolPart("x", { content: "短内容", args: '{"a":1}', summary: "短摘要" }),
		]);
		assert.ok(trace);
		assert.equal(trace[0].content, "短内容");
		assert.equal(trace[0].args, '{"a":1}');
		assert.equal(trace[0].summary, "短摘要");
	});

	it("每轮最多 8 条：超出保留最近的 8 条", () => {
		const parts = Array.from({ length: 12 }, (_, i) => toolPart(`t${i}`));
		const trace = toolTraceFromParts(parts);
		assert.ok(trace);
		assert.equal(trace.length, 8);
		assert.deepEqual(
			trace.map((t) => t.name),
			["t4", "t5", "t6", "t7", "t8", "t9", "t10", "t11"],
		);
	});

	it("整轮总字符上限 ≤ 6000：超了从最旧丢掉，保留较新的", () => {
		// 每条约 1400+ 字符：4 条约 5600 在预算内，5 条约 7000 超预算
		const parts = Array.from({ length: 6 }, (_, i) =>
			toolPart(`t${i}`, { content: String(i).repeat(1400) }),
		);
		const trace = toolTraceFromParts(parts);
		assert.ok(trace);
		assert.ok(trace.length >= 1 && trace.length < 6);
		const total = trace.reduce(
			(sum, t) =>
				sum +
				t.name.length +
				(t.args?.length ?? 0) +
				(t.summary?.length ?? 0) +
				(t.content?.length ?? 0),
			0,
		);
		assert.ok(total <= 6000, `total=${total}`);
		// 保留的是尾部（最近的那几条）
		assert.equal(trace[trace.length - 1].name, "t5");
		assert.equal(trace[0].name, "t2");
		assert.equal(trace.length, 4);
	});
});

describe("MirrorTurn.toolTrace 经截断计划保留/丢弃", () => {
	const traceOf = (name: string): MirrorToolTrace[] => [
		{ name, args: "{}", summary: "s", ok: true, content: "c" },
	];
	const mirror: MirrorTurn[] = [
		{ role: "user", content: "q1" },
		{ role: "assistant", content: "a1", toolTrace: traceOf("t1") },
		{ role: "user", content: "q2" },
		{ role: "assistant", content: "a2", toolTrace: traceOf("t2") },
	];
	const msgs = [
		{ role: "user", content: "q1" },
		{ role: "assistant", parts: [] },
		{ role: "user", content: "q2" },
		{ role: "assistant", parts: [] },
	] as const;

	it("pushMirror 保留 toolTrace 且返回新数组", () => {
		const base: MirrorTurn[] = [{ role: "user", content: "q1" }];
		const turn: MirrorTurn = {
			role: "assistant",
			content: "a1",
			toolTrace: traceOf("t1"),
		};
		const next = pushMirror(base, turn);
		assert.notEqual(next, base);
		assert.equal(base.length, 1);
		assert.deepEqual(next[1].toolTrace, turn.toolTrace);
	});

	it("planRegenerate 只丢最后一轮（含其 toolTrace），上一轮轨迹保留", () => {
		const plan = planRegenerate(msgs, mirror);
		assert.ok(plan);
		assert.equal(plan.mirrorCut, 2);
		const kept = truncateBefore(mirror, plan.mirrorCut);
		assert.equal(kept.length, 2);
		assert.deepEqual(kept[1].toolTrace, traceOf("t1"));
		assert.equal(
			kept.some((t) => t.toolTrace?.[0]?.name === "t2"),
			false,
		);
	});

	it("planEdit 编辑最后一轮：保留前面轮的轨迹；编辑第一轮：整段丢掉含轨迹", () => {
		const editLast = planEdit(msgs, mirror, 2);
		assert.ok(editLast);
		const kept = truncateBefore(mirror, editLast.mirrorCut);
		assert.deepEqual(kept[1].toolTrace, traceOf("t1"));
		assert.equal(
			kept.some((t) => t.toolTrace?.[0]?.name === "t2"),
			false,
		);

		const editFirst = planEdit(msgs, mirror, 0);
		assert.ok(editFirst);
		assert.equal(editFirst.mirrorCut, 0);
		assert.deepEqual(truncateBefore(mirror, editFirst.mirrorCut), []);
	});
});

describe("mirrorForRequest 保留 toolTrace、只给最后 user 带 images", () => {
	const IMG = "data:image/jpeg;base64,AAAA";
	const IMG2 = "data:image/jpeg;base64,BBBB";
	const trace: MirrorToolTrace[] = [
		{
			name: "search_site",
			args: '{"q":"x"}',
			summary: "2 条",
			ok: true,
			content: "...",
		},
	];

	it("最后一条 user 带 images，旧 user 摘掉；assistant toolTrace 原样保留且是新对象", () => {
		const mirror: MirrorTurn[] = [
			{ role: "user", content: "q1", images: [IMG] },
			{ role: "assistant", content: "a1", toolTrace: trace },
			{ role: "user", content: "q2", images: [IMG2] },
			{ role: "assistant", content: "a2" },
		];
		const out = mirrorForRequest(mirror);
		assert.deepEqual(out, [
			{ role: "user", content: "q1" },
			{ role: "assistant", content: "a1", toolTrace: trace },
			{ role: "user", content: "q2", images: [IMG2] },
			{ role: "assistant", content: "a2" },
		]);
		// 不能把原数组/原元素引用直接交出去（$state 代理）
		assert.notEqual(out[1], mirror[1]);
		assert.notEqual(out[1].toolTrace, mirror[1].toolTrace);
		assert.notEqual(out[1].toolTrace?.[0], mirror[1].toolTrace?.[0]);
	});

	it("没有 toolTrace / images 时形状与改造前一致（不带多余字段）", () => {
		const mirror: MirrorTurn[] = [
			{ role: "user", content: "q" },
			{ role: "assistant", content: "a" },
		];
		const out = mirrorForRequest(mirror);
		assert.deepEqual(out, mirror);
		assert.equal("toolTrace" in out[1], false);
		assert.equal("images" in out[0], false);
	});

	it("空 toolTrace 数组不写进请求", () => {
		const out = mirrorForRequest([
			{ role: "assistant", content: "a", toolTrace: [] },
		]);
		assert.equal("toolTrace" in out[0], false);
	});
});
