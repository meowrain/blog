import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	type ConversationMeta,
	IMAGE_PLACEHOLDER,
	MAX_PARALLEL_RUNS,
	type MirrorTurn,
	RAIL_DEFAULT_REM,
	RAIL_MAX_REM,
	RAIL_MIN_REM,
	type SessionStatus,
	canMutate,
	canSelect,
	canStartNew,
	clampRailWidth,
	countUsersBefore,
	deriveTitle,
	extractImageUrls,
	isLastRoundAnswer,
	isLastUserTurn,
	lastUserIndex,
	nextStatus,
	parseHistoryMessages,
	parseRailWidth,
	planEdit,
	planRegenerate,
	pushMirror,
	removeConversation,
	renameConversation,
	stripImageMarkdown,
	touchConversation,
	truncateBefore,
	upsertConversation,
} from "../src/utils/chat-core.ts";

function meta(id: string, updatedAt: number, title = id): ConversationMeta {
	return { id, title, updatedAt };
}

describe("deriveTitle", () => {
	it("压掉换行与多余空白", () => {
		assert.equal(deriveTitle("  hello\n\n  world \t "), "hello world");
	});

	it("中文按字截到 24 个码点", () => {
		const text = "关".repeat(40);
		const title = deriveTitle(text);
		assert.equal(Array.from(title).length, 24);
		assert.equal(title, "关".repeat(24));
	});

	it("emoji 不会被切成半个（按码点而不是 UTF-16 单元）", () => {
		const text = "🎉".repeat(30);
		const title = deriveTitle(text);
		assert.equal(Array.from(title).length, 24);
		assert.equal(title, "🎉".repeat(24));
		assert.ok(!title.includes("\uFFFD"));
	});

	it("超长 ASCII 截断并保留可读前缀", () => {
		const title = deriveTitle("a".repeat(100));
		assert.equal(title.length, 24);
	});

	it("空输入回落，fallback 也遵守长度上限", () => {
		assert.equal(deriveTitle(""), "新对话");
		assert.equal(deriveTitle("   \n "), "新对话");
		assert.equal(deriveTitle("", "之前的对话"), "之前的对话");
		assert.equal(Array.from(deriveTitle("", "x".repeat(50))).length, 24);
	});
});

describe("upsertConversation", () => {
	it("返回新数组，不改入参", () => {
		const list = [meta("a", 1)];
		const next = upsertConversation(list, meta("b", 2));
		assert.notEqual(next, list);
		assert.equal(list.length, 1);
		assert.deepEqual(
			next.map((c) => c.id),
			["b", "a"],
		);
	});

	it("按 updatedAt 倒序", () => {
		const next = upsertConversation(
			upsertConversation([], meta("a", 1)),
			meta("b", 3),
		);
		assert.deepEqual(
			next.map((c) => c.id),
			["b", "a"],
		);
	});

	it("同 id 不重复，原位更新标题与时间", () => {
		const list = [meta("a", 5, "旧标题"), meta("b", 3)];
		const next = upsertConversation(list, meta("a", 9, "新标题"));
		assert.equal(next.length, 2);
		assert.equal(next[0].id, "a");
		assert.equal(next[0].title, "新标题");
	});

	it("超过上限淘汰最旧的一条", () => {
		let list: ConversationMeta[] = [];
		for (let i = 0; i < 5; i++)
			list = upsertConversation(list, meta(`c${i}`, i), 3);
		assert.deepEqual(
			list.map((c) => c.id),
			["c4", "c3", "c2"],
		);
	});

	it("默认上限 30", () => {
		let list: ConversationMeta[] = [];
		for (let i = 0; i < 40; i++)
			list = upsertConversation(list, meta(`c${i}`, i));
		assert.equal(list.length, 30);
		assert.equal(list[0].id, "c39");
		assert.equal(list[29].id, "c10");
	});
});

describe("removeConversation / renameConversation / touchConversation", () => {
	const list = [meta("a", 1, "甲"), meta("b", 2, "乙")];

	it("删除命中项，其余不动", () => {
		assert.deepEqual(
			removeConversation(list, "a").map((c) => c.id),
			["b"],
		);
		assert.equal(removeConversation(list, "zzz").length, 2);
	});

	it("重命名，空标题回落", () => {
		assert.equal(renameConversation(list, "a", "  新名字 ")[0].title, "新名字");
		assert.equal(renameConversation(list, "a", "   ")[0].title, "新对话");
		assert.equal(renameConversation(list, "b", "不动")[0].title, "甲");
	});

	it("touch 刷新时间并重排", () => {
		const next = touchConversation(list, "a", 100);
		assert.deepEqual(
			next.map((c) => c.id),
			["a", "b"],
		);
		assert.equal(next[0].updatedAt, 100);
	});
});

describe("extractImageUrls / stripImageMarkdown", () => {
	it("捞 Markdown 图片链接并去重", () => {
		const text =
			"看图\n![图片](https://img/a.jpg)\n![x](https://img/b.png)\n![again](https://img/a.jpg)";
		assert.deepEqual(extractImageUrls(text), [
			"https://img/a.jpg",
			"https://img/b.png",
		]);
	});

	it("没有图片时返回空数组", () => {
		assert.deepEqual(extractImageUrls("普通文本"), []);
	});

	it("去掉末尾的图片行，前面正文保留", () => {
		assert.equal(
			stripImageMarkdown(
				"这是什么？\n![图片](https://img/a.jpg)\n![图片](https://img/b.jpg)",
			),
			"这是什么？",
		);
	});

	it("正文中间的图片不动", () => {
		const text = "前 ![图片](https://img/a.jpg) 后";
		assert.equal(stripImageMarkdown(text), text);
	});
});

describe("parseHistoryMessages", () => {
	it("优先读 metadata.images，正文里的 Markdown 图片被剥掉", () => {
		const turns = parseHistoryMessages([
			{
				role: "user",
				content: "看图\n![图片](https://img/a.jpg)",
				metadata: { images: ["https://img/a.jpg"] },
			},
			{ role: "assistant", content: "这是一只猫" },
		]);
		assert.equal(turns.length, 2);
		assert.equal(turns[0].content, "看图");
		assert.deepEqual(turns[0].images, ["https://img/a.jpg"]);
		assert.deepEqual(turns[1].images, []);
	});

	it("没有 metadata 时用正则回捞", () => {
		const turns = parseHistoryMessages([
			{
				role: "user",
				content: "看图\n![图片](https://img/a.jpg)\n![图片](https://img/b.jpg)",
			},
		]);
		assert.deepEqual(turns[0].images, [
			"https://img/a.jpg",
			"https://img/b.jpg",
		]);
		assert.equal(turns[0].content, "看图");
	});

	it("data URL 也能从 metadata 还原（现在是直传，不再是图床外链）", () => {
		const dataUrl = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQ==";
		const turns = parseHistoryMessages([
			{
				role: "user",
				content: "看图",
				metadata: { images: [dataUrl] },
			},
			{ role: "assistant", content: "看到了" },
		]);
		assert.deepEqual(turns[0].images, [dataUrl]);
		assert.equal(turns[0].content, "看图");
	});

	it("纯图那一轮正文是「（图片）」占位时，回放后正文清空", () => {
		const dataUrl = "data:image/png;base64,AAAA";
		const turns = parseHistoryMessages([
			{
				role: "user",
				content: IMAGE_PLACEHOLDER,
				metadata: { images: [dataUrl] },
			},
		]);
		assert.deepEqual(turns[0].images, [dataUrl]);
		assert.equal(turns[0].content, "");
	});

	it("data URL 不会被正则在 ;base64, 处截歪（无 metadata 的老路径）", () => {
		const dataUrl = "data:image/jpeg;base64,AAAABBBBCCCC";
		const turns = parseHistoryMessages([
			{ role: "user", content: `看图\n![图片](${dataUrl})` },
		]);
		assert.deepEqual(turns[0].images, [dataUrl]);
		assert.equal(turns[0].content, "看图");
	});

	it("外链与 data URL 混着的老会话都能还原", () => {
		const turns = parseHistoryMessages([
			{
				role: "user",
				content: "两张",
				metadata: {
					images: ["https://img/a.jpg", "data:image/png;base64,QQ=="],
				},
			},
		]);
		assert.deepEqual(turns[0].images, [
			"https://img/a.jpg",
			"data:image/png;base64,QQ==",
		]);
	});

	it("老数据（纯文本、无图片）原样保留", () => {
		const turns = parseHistoryMessages([{ role: "user", content: "老消息" }]);
		assert.deepEqual(turns[0], {
			role: "user",
			content: "老消息",
			images: [],
			parts: [],
		});
	});

	it("脏数据被跳过，读不到就返回空", () => {
		assert.deepEqual(parseHistoryMessages(null), []);
		assert.deepEqual(parseHistoryMessages("nope"), []);
		assert.deepEqual(
			parseHistoryMessages([
				null,
				1,
				{ role: "system", content: "x" },
				{ role: "user", content: "" },
			]),
			[],
		);
	});

	it("超出 limit 时保留最新的几条", () => {
		const raw = Array.from({ length: 10 }, (_, i) => ({
			role: i % 2 === 0 ? "user" : "assistant",
			content: `m${i}`,
		}));
		const turns = parseHistoryMessages(raw, 3);
		assert.deepEqual(
			turns.map((t) => t.content),
			["m7", "m8", "m9"],
		);
	});

	it("还原 metadata.parts，刷新后播放卡还能画回来", () => {
		const card = JSON.stringify({
			card: { title: "深夜电台", tracks: [{ id: "1", name: "晴天" }] },
		});
		const turns = parseHistoryMessages([
			{
				role: "assistant",
				content: "播放卡出好了。",
				metadata: {
					parts: [
						{ kind: "text", content: "播放卡出好了。" },
						{
							kind: "tool",
							id: "call_1",
							name: "radio_play",
							args: '{"picks":[]}',
							summary: "7 首",
							content: card,
							ok: true,
						},
					],
				},
			},
		]);
		assert.equal(turns[0].parts.length, 2);
		assert.deepEqual(turns[0].parts[0], {
			kind: "text",
			content: "播放卡出好了。",
		});
		const tool = turns[0].parts[1];
		assert.equal(tool.kind, "tool");
		if (tool.kind === "tool") {
			assert.equal(tool.name, "radio_play");
			assert.equal(tool.status, "done");
			assert.equal(tool.content, card);
		}
	});

	it("工具失败时记成 error，params 缺失也不崩", () => {
		const turns = parseHistoryMessages([
			{
				role: "assistant",
				content: "没找到。",
				metadata: {
					parts: [
						{
							kind: "tool",
							id: "c1",
							name: "search",
							ok: false,
							summary: "调用失败",
							content: "",
						},
					],
				},
			},
		]);
		const tool = turns[0].parts[0];
		assert.equal(tool.kind, "tool");
		if (tool.kind === "tool") {
			assert.equal(tool.status, "error");
			assert.equal(tool.args, "");
		}
	});

	it("parts 结构不合法时整段丢弃，退回按正文单条渲染", () => {
		for (const parts of [
			"nope",
			[null],
			[{ kind: "video", content: "x" }],
			[{ kind: "tool", id: "", name: "x" }],
			[{ kind: "text", content: 1 }],
		]) {
			const turns = parseHistoryMessages([
				{ role: "assistant", content: "正文", metadata: { parts } },
			]);
			assert.deepEqual(turns[0].parts, [], `parts=${JSON.stringify(parts)}`);
			assert.equal(turns[0].content, "正文");
		}
	});

	it("正文为空但带卡片片段时不能丢（只出卡不说话的那轮）", () => {
		const turns = parseHistoryMessages([
			{
				role: "assistant",
				content: "",
				metadata: {
					parts: [
						{
							kind: "tool",
							id: "c1",
							name: "radio_play",
							args: "{}",
							summary: "7 首",
							content: '{"card":{"title":"电台","tracks":[]}}',
							ok: true,
						},
					],
				},
			},
		]);
		assert.equal(turns.length, 1);
		assert.equal(turns[0].parts.length, 1);
		assert.equal(turns[0].content, "");
	});

	it("用户消息不读 parts（气泡本来就是纯文本）", () => {
		const turns = parseHistoryMessages([
			{
				role: "user",
				content: "你好",
				metadata: {
					parts: [{ kind: "text", content: "你好" }],
				},
			},
		]);
		assert.deepEqual(turns[0].parts, []);
	});
});

// ── 会话运行态 ──────────────────────────────────────────────────────────

describe("canSelect", () => {
	const statuses: SessionStatus[] = ["idle", "streaming", "restoring", "error"];

	it("只有 restoring 拦切换，streaming 必须放行", () => {
		assert.equal(canSelect({ status: "idle", isCurrent: false }), true);
		assert.equal(canSelect({ status: "streaming", isCurrent: false }), true);
		assert.equal(canSelect({ status: "error", isCurrent: false }), true);
		assert.equal(canSelect({ status: "restoring", isCurrent: false }), false);
	});

	it("四个状态全覆盖且只看 status", () => {
		for (const status of statuses) {
			assert.equal(
				canSelect({ status, isCurrent: true }),
				status !== "restoring",
				status,
			);
			assert.equal(
				canSelect({ status, isCurrent: false }),
				status !== "restoring",
				status,
			);
		}
	});
});

describe("canMutate", () => {
	it("自己在跑或恢复中才禁用", () => {
		assert.equal(canMutate({ status: "idle", isCurrent: false }), true);
		assert.equal(canMutate({ status: "error", isCurrent: false }), true);
		assert.equal(canMutate({ status: "streaming", isCurrent: false }), false);
		assert.equal(canMutate({ status: "restoring", isCurrent: false }), false);
	});

	it("别的会话在跑不影响这条：判定只看传入的那条状态", () => {
		// 「A 在 streaming、B 在 idle」—— 对 B 的改名/清空/删除必须都可用
		const a = { status: "streaming" as SessionStatus, isCurrent: false };
		const b = { status: "idle" as SessionStatus, isCurrent: false };
		assert.equal(canMutate(a), false);
		assert.equal(canMutate(b), true);
	});

	it("当前会话自己也在跑时同样禁用（isCurrent 不影响判定）", () => {
		assert.equal(canMutate({ status: "streaming", isCurrent: true }), false);
	});
});

describe("canStartNew", () => {
	it("默认上限是 3", () => {
		assert.equal(MAX_PARALLEL_RUNS, 3);
		assert.equal(canStartNew(0), true);
		assert.equal(canStartNew(2), true);
		assert.equal(canStartNew(3), false);
	});

	it("边界 0 / 2 / 3 / 4", () => {
		assert.equal(canStartNew(0), true);
		assert.equal(canStartNew(2), true);
		assert.equal(canStartNew(3), false);
		assert.equal(canStartNew(4), false);
	});

	it("可以自定义上限", () => {
		assert.equal(canStartNew(1, 1), false);
		assert.equal(canStartNew(0, 1), true);
	});

	it("异常输入不炸：负数按 0 算，上限至少 1", () => {
		assert.equal(canStartNew(-5), true);
		assert.equal(canStartNew(0, 0), true);
		assert.equal(canStartNew(1, 0), false);
		assert.equal(canStartNew(1.9), true);
	});
});

describe("nextStatus", () => {
	it("失败 -> error（即使队列非空）", () => {
		assert.equal(
			nextStatus({ aborted: false, failed: true, queued: 0 }),
			"error",
		);
		assert.equal(
			nextStatus({ aborted: false, failed: true, queued: 3 }),
			"error",
		);
	});

	it("中止 -> idle（队列也已清空）", () => {
		assert.equal(
			nextStatus({ aborted: true, failed: false, queued: 0 }),
			"idle",
		);
	});

	it("队列非空 -> streaming", () => {
		assert.equal(
			nextStatus({ aborted: false, failed: false, queued: 1 }),
			"streaming",
		);
	});

	it("正常收尾且无排队 -> idle", () => {
		assert.equal(
			nextStatus({ aborted: false, failed: false, queued: 0 }),
			"idle",
		);
	});

	it("中止优先于队列（停止了就不再自己跑起来）", () => {
		assert.equal(
			nextStatus({ aborted: true, failed: false, queued: 2 }),
			"idle",
		);
	});

	it("失败优先于中止（同时为真时按失败报错）", () => {
		assert.equal(
			nextStatus({ aborted: true, failed: true, queued: 0 }),
			"error",
		);
	});
});

describe("pushMirror", () => {
	it("返回新数组，不改原数组", () => {
		const base: MirrorTurn[] = [{ role: "user", content: "a" }];
		const next = pushMirror(base, { role: "assistant", content: "b" });
		assert.deepEqual(base, [{ role: "user", content: "a" }]);
		assert.deepEqual(next, [
			{ role: "user", content: "a" },
			{ role: "assistant", content: "b" },
		]);
	});

	it("多个会话交错写入时，各会话内顺序不变（并发不串台）", () => {
		let a: MirrorTurn[] = [];
		let b: MirrorTurn[] = [];
		const turns: { who: "a" | "b"; turn: MirrorTurn }[] = [
			{ who: "a", turn: { role: "user", content: "A1" } },
			{ who: "b", turn: { role: "user", content: "B1" } },
			{ who: "a", turn: { role: "assistant", content: "A1答" } },
			{ who: "b", turn: { role: "assistant", content: "B1答" } },
			{ who: "a", turn: { role: "user", content: "A2" } },
			{ who: "b", turn: { role: "user", content: "B2" } },
		];
		for (const t of turns) {
			if (t.who === "a") a = pushMirror(a, t.turn);
			else b = pushMirror(b, t.turn);
		}
		assert.deepEqual(
			a.map((m) => `${m.role}:${m.content}`),
			["user:A1", "assistant:A1答", "user:A2"],
		);
		assert.deepEqual(
			b.map((m) => `${m.role}:${m.content}`),
			["user:B1", "assistant:B1答", "user:B2"],
		);
	});

	it("图片只跟着 user 轮次走", () => {
		const next = pushMirror([], {
			role: "user",
			content: "看图",
			images: ["https://x/1.jpg"],
		});
		assert.deepEqual(next[0].images, ["https://x/1.jpg"]);
	});

	it("同会话内末尾始终只有一个 user（服务端历史裁切的约定）", () => {
		let m: MirrorTurn[] = [];
		m = pushMirror(m, { role: "user", content: "q1" });
		m = pushMirror(m, { role: "assistant", content: "a1" });
		m = pushMirror(m, { role: "user", content: "q2" });
		assert.equal(m[m.length - 1].role, "user");
		assert.equal(m.filter((t) => t.role === "user").length, 2);
	});
});

describe("clampRailWidth", () => {
	it("区间内原样保留，小数留两位", () => {
		assert.equal(clampRailWidth(18), 18);
		assert.equal(clampRailWidth(15.5), 15.5);
		assert.equal(clampRailWidth(16.123456), 16.12);
	});

	it("越界夹到两端", () => {
		assert.equal(clampRailWidth(2), RAIL_MIN_REM);
		assert.equal(clampRailWidth(-100), RAIL_MIN_REM);
		assert.equal(clampRailWidth(999), RAIL_MAX_REM);
	});

	it("NaN / Infinity 回落默认宽度", () => {
		assert.equal(clampRailWidth(Number.NaN), RAIL_DEFAULT_REM);
		assert.equal(clampRailWidth(Number.POSITIVE_INFINITY), RAIL_DEFAULT_REM);
	});
});

describe("parseRailWidth", () => {
	it("空值回默认", () => {
		assert.equal(parseRailWidth(null), RAIL_DEFAULT_REM);
		assert.equal(parseRailWidth(undefined), RAIL_DEFAULT_REM);
		assert.equal(parseRailWidth(""), RAIL_DEFAULT_REM);
	});

	it("存下来的数字读得回来", () => {
		assert.equal(parseRailWidth("20"), 20);
		assert.equal(parseRailWidth("14.5"), 14.5);
	});

	it("脏数据回默认而不是把侧栏卡住", () => {
		assert.equal(parseRailWidth("abc"), RAIL_DEFAULT_REM);
		assert.equal(parseRailWidth("{}"), RAIL_DEFAULT_REM);
	});

	it("存量越界值按区间收拢", () => {
		assert.equal(parseRailWidth("3"), RAIL_MIN_REM);
		assert.equal(parseRailWidth("80"), RAIL_MAX_REM);
	});
});

// ── 重答 / 编辑重发：截断计划 ──────────────────────────────────────────

/** 造一条 user 气泡（msgs 里的形状） */
function u(
	content: string,
	images?: string[],
): { role: "user"; content: string; images?: string[] } {
	return images ? { role: "user", content, images } : { role: "user", content };
}

/** 造一条 assistant 气泡（msgs 里的形状，正文在 parts 里，这里只关心 role） */
function a(): { role: "assistant" } {
	return { role: "assistant" };
}

describe("truncateBefore", () => {
	it("按下标截断，保留前 N 条", () => {
		assert.deepEqual(truncateBefore([1, 2, 3, 4], 2), [1, 2]);
	});

	it("不越界：负数当 0，超过长度当整段", () => {
		assert.deepEqual(truncateBefore([1, 2, 3], -5), []);
		assert.deepEqual(truncateBefore([1, 2, 3], 99), [1, 2, 3]);
	});

	it("NaN / Infinity 不炸", () => {
		assert.deepEqual(truncateBefore([1, 2, 3], Number.NaN), []);
		assert.deepEqual(
			truncateBefore([1, 2, 3], Number.POSITIVE_INFINITY),
			[1, 2, 3],
		);
	});

	it("返回新数组，不改原数组", () => {
		const src = [1, 2, 3];
		const out = truncateBefore(src, 1);
		out.push(9);
		assert.deepEqual(src, [1, 2, 3]);
	});
});

describe("lastUserIndex / countUsersBefore", () => {
	it("找到最后一个 user 轮", () => {
		assert.equal(lastUserIndex([u("q1"), a(), u("q2"), a()]), 2);
	});

	it("没有 user 返回 -1", () => {
		assert.equal(lastUserIndex([a(), a()]), -1);
		assert.equal(lastUserIndex([]), -1);
	});

	it("数出下标之前有几个 user 轮", () => {
		const msgs = [u("q1"), a(), u("q2"), a()];
		assert.equal(countUsersBefore(msgs, 0), 0);
		assert.equal(countUsersBefore(msgs, 2), 1);
		assert.equal(countUsersBefore(msgs, 4), 2);
	});

	it("下标越界按边界算", () => {
		const msgs = [u("q1"), a()];
		assert.equal(countUsersBefore(msgs, -3), 0);
		assert.equal(countUsersBefore(msgs, 99), 1);
	});
});

describe("planRegenerate", () => {
	it("截掉最后一条 assistant，保留那条 user 原样重发", () => {
		const msgs = [u("q1"), a(), u("q2"), a()];
		const mirror: MirrorTurn[] = [
			{ role: "user", content: "q1" },
			{ role: "assistant", content: "a1" },
			{ role: "user", content: "q2" },
			{ role: "assistant", content: "a2" },
		];
		const plan = planRegenerate(msgs, mirror);
		assert.ok(plan);
		assert.equal(plan.msgCut, 2);
		assert.equal(plan.mirrorCut, 2);
		assert.equal(plan.question, "q2");
		// 两份状态同步截断后，长度一致、末尾都是那轮 user
		assert.equal(truncateBefore(msgs, plan.msgCut).length, 2);
		assert.equal(truncateBefore(mirror, plan.mirrorCut).length, 2);
	});

	it("带上原图的 data URL，重发不丢图", () => {
		const msgs = [u("（图片）", ["data:image/jpeg;base64,AAA"]), a()];
		const mirror: MirrorTurn[] = [
			{
				role: "user",
				content: "（图片）",
				images: ["data:image/jpeg;base64,AAA"],
			},
			{ role: "assistant", content: "a" },
		];
		const plan = planRegenerate(msgs, mirror);
		assert.ok(plan);
		assert.deepEqual(plan.images, ["data:image/jpeg;base64,AAA"]);
	});

	it("末尾没有 assistant 时不炸：等价于原样再发一次", () => {
		const msgs = [u("q1"), a(), u("q2")];
		const mirror: MirrorTurn[] = [
			{ role: "user", content: "q1" },
			{ role: "assistant", content: "a1" },
			{ role: "user", content: "q2" },
		];
		const plan = planRegenerate(msgs, mirror);
		assert.ok(plan);
		assert.equal(plan.msgCut, 2);
		assert.equal(plan.mirrorCut, 2);
		assert.equal(plan.question, "q2");
	});

	it("只有一条 user 时不越界：截到空，再整条重发", () => {
		const msgs = [u("q1"), a()];
		const mirror: MirrorTurn[] = [
			{ role: "user", content: "q1" },
			{ role: "assistant", content: "a1" },
		];
		const plan = planRegenerate(msgs, mirror);
		assert.ok(plan);
		assert.equal(plan.msgCut, 0);
		assert.equal(plan.mirrorCut, 0);
		assert.deepEqual(truncateBefore(msgs, plan.msgCut), []);
		assert.deepEqual(truncateBefore(mirror, plan.mirrorCut), []);
	});

	it("空会话 / 只有 assistant 返回 null", () => {
		assert.equal(planRegenerate([], []), null);
		assert.equal(planRegenerate([a()], []), null);
	});

	it("mirror 少一条 assistant（只出卡片那轮没落库）也按 user 轮对齐", () => {
		// msgs 里的 a() 是只出卡片那轮：有气泡、mirror 里没有
		const msgs = [u("q1"), a(), u("q2"), a()];
		const mirror: MirrorTurn[] = [
			{ role: "user", content: "q1" },
			{ role: "user", content: "q2" },
			{ role: "assistant", content: "a2" },
		];
		const plan = planRegenerate(msgs, mirror);
		assert.ok(plan);
		assert.equal(plan.msgCut, 2);
		// 第 2 个 user 轮在 mirror 的下标 1
		assert.equal(plan.mirrorCut, 1);
	});

	it("mirror 已被清空（失败那轮）时截断位置不越界", () => {
		const msgs = [u("q1"), a(), u("q2"), a()];
		const plan = planRegenerate(msgs, []);
		assert.ok(plan);
		assert.equal(plan.mirrorCut, 0);
		assert.deepEqual(truncateBefore([], plan.mirrorCut), []);
	});

	it("连跑三次重答，每次都只留一条 user（不串台、不累积）", () => {
		let msgs: ReturnType<typeof u | typeof a>[] = [u("q1"), a()];
		let mirror: MirrorTurn[] = [
			{ role: "user", content: "q1" },
			{ role: "assistant", content: "a1" },
		];
		for (const answer of ["a1", "a2", "a3"]) {
			const plan = planRegenerate(msgs, mirror);
			assert.ok(plan);
			msgs = [...truncateBefore(msgs, plan.msgCut), u(plan.question), a()];
			mirror = [
				...truncateBefore(mirror, plan.mirrorCut),
				{ role: "user", content: plan.question },
				{ role: "assistant", content: answer },
			];
		}
		assert.equal(mirror.filter((m) => m.role === "user").length, 1);
		assert.equal(mirror.length, 2);
		assert.equal(msgs.length, 2);
	});
});

describe("planEdit", () => {
	it("截到被编辑那条 user 之前，正文与图片一并交回", () => {
		const msgs = [u("q1"), a(), u("q2"), a(), u("q3"), a()];
		const mirror: MirrorTurn[] = [
			{ role: "user", content: "q1" },
			{ role: "assistant", content: "a1" },
			{ role: "user", content: "q2" },
			{ role: "assistant", content: "a2" },
			{ role: "user", content: "q3" },
			{ role: "assistant", content: "a3" },
		];
		const plan = planEdit(msgs, mirror, 4);
		assert.ok(plan);
		assert.equal(plan.msgCut, 4);
		assert.equal(plan.mirrorCut, 4);
		assert.equal(plan.question, "q3");
	});

	it("改中间那轮照样能算截断（入口由 isLastUserTurn 收窄，不在这里判）", () => {
		const msgs = [u("q1"), a(), u("q2"), a(), u("q3"), a()];
		const plan = planEdit(msgs, [], 2);
		assert.ok(plan);
		assert.equal(plan.msgCut, 2);
		assert.equal(plan.question, "q2");
		// 但界面上这条不给入口
		assert.equal(isLastUserTurn(msgs, 2), false);
	});

	it("指向 assistant / 越界 / 空会话都返回 null", () => {
		const msgs = [u("q1"), a()];
		assert.equal(planEdit(msgs, [], 1), null);
		assert.equal(planEdit(msgs, [], 9), null);
		assert.equal(planEdit([], [], 0), null);
	});

	it("编辑第 2 轮后第 3 轮整段消失", () => {
		const msgs = [u("q1"), a(), u("q2"), a(), u("q3"), a()];
		const mirror: MirrorTurn[] = [];
		const plan = planEdit(msgs, mirror, 2);
		assert.ok(plan);
		assert.equal(truncateBefore(msgs, plan.msgCut).length, 2);
		assert.deepEqual(
			truncateBefore(msgs, plan.msgCut).map((m) => m.role),
			["user", "assistant"],
		);
	});
});

describe("isLastRoundAnswer / isLastUserTurn", () => {
	it("只有最后一轮 assistant 算「可重答」", () => {
		const msgs = [u("q1"), a(), u("q2"), a()];
		assert.equal(isLastRoundAnswer(msgs, 3), true);
		assert.equal(isLastRoundAnswer(msgs, 1), false);
		assert.equal(isLastRoundAnswer(msgs, 0), false);
	});

	it("末尾停在 user（失败那轮）时没有可重答的 assistant", () => {
		assert.equal(isLastRoundAnswer([u("q1"), a(), u("q2")], 1), false);
	});

	it("只有最后一条 user 可编辑", () => {
		const msgs = [u("q1"), a(), u("q2"), a()];
		assert.equal(isLastUserTurn(msgs, 2), true);
		assert.equal(isLastUserTurn(msgs, 0), false);
		assert.equal(isLastUserTurn(msgs, 3), false);
	});
});
