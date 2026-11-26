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
	deriveTitle,
	extractImageUrls,
	nextStatus,
	parseHistoryMessages,
	parseRailWidth,
	pushMirror,
	removeConversation,
	renameConversation,
	stripImageMarkdown,
	touchConversation,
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
